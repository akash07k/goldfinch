//! Loopback server that imitates a proxy sign-in page and traces its requests.

use std::{
    fs,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

pub(super) fn serve_proxy_sign_in(listener: TcpListener, root: PathBuf) {
    thread::spawn(move || {
        let trace = Arc::new(Mutex::new(
            fs::File::create(root.join("proxy-requests.log"))
                .expect("create proxy fixture request trace"),
        ));
        let denied = Arc::new(AtomicBool::new(false));
        let mut connection = 0;
        for incoming in listener.incoming() {
            let stream = incoming.expect("accept proxy fixture connection");
            connection += 1;
            proxy_trace(&trace, connection, "accepted");
            let trace = Arc::clone(&trace);
            let denied = Arc::clone(&denied);
            thread::spawn(move || serve_proxy_connection(stream, &trace, &denied, connection));
        }
    });
}

fn proxy_trace(trace: &Mutex<fs::File>, connection: usize, event: &str) {
    writeln!(
        trace.lock().expect("lock proxy fixture trace"),
        "connection {connection}: {event}"
    )
    .expect("record proxy fixture event");
}

fn serve_proxy_connection(
    mut stream: TcpStream,
    trace: &Mutex<fs::File>,
    denied_state: &AtomicBool,
    connection: usize,
) {
    // Long enough that another connection is served before an idle one expires.
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .expect("set proxy fixture read timeout");
    let mut request = Vec::new();
    let mut chunk = [0; 1024];
    while !request.windows(4).any(|window| window == b"\r\n\r\n") {
        let size = match stream.read(&mut chunk) {
            Ok(size) => size,
            Err(error) => {
                proxy_trace(
                    trace,
                    connection,
                    &format!("request read failed after {} bytes: {error}", request.len()),
                );
                return;
            }
        };
        if size == 0 {
            proxy_trace(
                trace,
                connection,
                &format!(
                    "connection closed after {} bytes without headers",
                    request.len()
                ),
            );
            return;
        }
        request.extend_from_slice(&chunk[..size]);
    }
    let request = String::from_utf8_lossy(&request);
    let (content_type, body, event) = if request.starts_with("GET / ") {
        (
            "text/html",
            r#"<script>
                        (async () => {
                          document.cookie = "proxy=granted; Path=/; SameSite=None; Secure";
                          let denied = true;
                          try {
                            if (window.__TAURI__?.core) {
                              await window.__TAURI__.core.invoke("bootstrap_snapshot");
                              denied = false;
                            }
                          } catch {}
                          await fetch(`/mark?denied=${denied}`);
                        })();
                        </script>"#
                .to_owned(),
            "sign-in page".to_owned(),
        )
    } else if request.starts_with("GET /mark?") {
        let denied = request.starts_with("GET /mark?denied=true ");
        denied_state.store(denied, Ordering::SeqCst);
        (
            "text/plain",
            "ok".to_owned(),
            format!("native denied: {denied}"),
        )
    } else if request.starts_with("GET /cookie ") {
        let cookie = request.to_ascii_lowercase().contains("proxy=granted");
        let denied = denied_state.load(Ordering::SeqCst);
        (
            "application/json",
            format!(r#"{{"ok":{}}}"#, cookie && denied),
            format!("cookie present: {cookie}; native denied: {denied}"),
        )
    } else {
        (
            "text/plain",
            "unexpected".to_owned(),
            "unexpected request".to_owned(),
        )
    };
    proxy_trace(trace, connection, &event);
    let response = format!(
        "HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: http://tauri.localhost\r\nAccess-Control-Allow-Credentials: true\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    if let Err(error) = stream.write_all(response.as_bytes()) {
        proxy_trace(
            trace,
            connection,
            &format!("response write failed: {error}"),
        );
    }
}

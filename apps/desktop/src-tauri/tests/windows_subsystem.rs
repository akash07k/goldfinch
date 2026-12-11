//! Tests the Windows desktop executable's subsystem.
#![cfg(windows)]

#[test]
fn desktop_binary_uses_windows_gui_subsystem() {
    let exe = std::fs::read(env!("CARGO_BIN_EXE_goldfinch")).unwrap();
    assert_eq!(&exe[..2], b"MZ");
    let pe = usize::try_from(u32::from_le_bytes(exe[0x3c..0x40].try_into().unwrap()))
        .expect("PE header offset must fit in usize");
    assert_eq!(&exe[pe..pe + 4], b"PE\0\0");
    let optional_header = pe + 24;
    let subsystem = u16::from_le_bytes(
        exe[optional_header + 68..optional_header + 70]
            .try_into()
            .unwrap(),
    );
    assert_eq!(
        subsystem, 2,
        "the desktop binary must use the Windows GUI subsystem"
    );
}

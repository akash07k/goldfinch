import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LocalNetworkSettings, LocalNetworkStatus } from "contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { pressOnEnter } from "../../action-shortcuts";
import { useRetryFocus } from "../use-retry-focus";

export function LocalNetworkSettings({
  status,
  error,
  saving,
  disabled,
  save,
  refresh,
  reload,
}: {
  status?: LocalNetworkStatus;
  error: string;
  saving: boolean;
  disabled: boolean;
  save: (preference: LocalNetworkSettings) => Promise<void>;
  refresh: () => void;
  reload?: () => void;
}) {
  // A status loaded earlier may predate clients that connected since.
  useEffect(() => {
    if (status) reload?.();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- reload once when the section is shown
  }, []);
  const savedPort = status?.preference.port;
  const [edited, setEdited] = useState<{ savedPort: number | undefined; value: string }>();
  const initiating = useRef<HTMLButtonElement>(null);
  const portInput = useRef<HTMLInputElement>(null);
  const changePort = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const keepFocus = useRetryFocus(() => heading.current);
  const port = edited && edited.savedPort === savedPort ? edited.value : String(savedPort ?? "");
  const number = Number(port);
  const valid = /^\d+$/u.test(port) && Number.isInteger(number) && number >= 1 && number <= 65535;
  const unavailable = disabled || saving || !status;

  useLayoutEffect(() => {
    const opener = initiating.current;
    if (!opener || saving) return;
    initiating.current = null;
    if (
      !opener.isConnected &&
      (document.activeElement === opener || document.activeElement === document.body)
    )
      (portInput.current && !portInput.current.disabled
        ? portInput.current
        : heading.current
      )?.focus();
  }, [saving, status]);

  function change(preference: LocalNetworkSettings, button: HTMLButtonElement) {
    initiating.current = document.activeElement === button ? button : null;
    void save(preference);
  }

  return (
    <section aria-labelledby="local-network-heading">
      <h2 id="local-network-heading" ref={heading} tabIndex={-1}>
        Local network access
      </h2>
      <p id="local-network-warning">
        Anyone who can reach this backend can access its data and execute tools. Access is
        unauthenticated, and plain HTTP does not protect its traffic.
      </p>
      {status && <p>Network access is {status.active ? "enabled" : "disabled"}.</p>}
      {status?.active && (
        <p id="local-network-clients">
          {status.connected === 1
            ? "1 client is connected. Changing the port or disabling access disconnects it."
            : status.connected
              ? `${status.connected} clients are connected. Changing the port or disabling access disconnects them.`
              : "No clients are connected."}
        </p>
      )}
      {(error || status?.error) && <p>Local network access error: {error || status?.error}</p>}
      {!status && error && (
        <Button
          type="button"
          disabled={disabled}
          onClick={(event) => {
            keepFocus(event.currentTarget);
            refresh();
          }}
        >
          Retry network status
        </Button>
      )}
      {status?.active && status.urls.length === 0 && <p>No network address is available.</p>}
      {status?.urls.map((url, index) => (
        <Field key={url}>
          <FieldLabel htmlFor={`local-network-url-${index}`}>
            {status.urls.length > 1
              ? `Connection URL ${index + 1} of ${status.urls.length}`
              : "Connection URL"}
          </FieldLabel>
          <Input id={`local-network-url-${index}`} value={url} readOnly />
        </Field>
      ))}
      <FieldGroup>
        <Field data-invalid={port !== "" && !valid}>
          <FieldLabel htmlFor="local-network-port">Port</FieldLabel>
          <Input
            ref={portInput}
            id="local-network-port"
            type="number"
            min={1}
            max={65535}
            value={port}
            disabled={unavailable}
            aria-invalid={port !== "" && !valid}
            aria-describedby="local-network-port-description"
            onChange={(event) => setEdited({ savedPort, value: event.currentTarget.value })}
            // Enter never enables access: that needs the button.
            onKeyDown={(event) => pressOnEnter(event, changePort.current)}
          />
          <FieldDescription id="local-network-port-description">
            Choose a port from 1 to 65535. It takes effect when you enable access or change the
            port.
          </FieldDescription>
        </Field>
      </FieldGroup>
      {status?.active ? (
        <Button
          key="change"
          ref={changePort}
          type="button"
          aria-describedby="local-network-clients"
          disabled={unavailable || !valid || (number === status.preference.port && !status.error)}
          onClick={(event) => change({ enabled: true, port: number }, event.currentTarget)}
        >
          Change port
        </Button>
      ) : (
        <Button
          key="enable"
          type="button"
          aria-describedby="local-network-warning"
          disabled={unavailable || !valid}
          onClick={(event) => change({ enabled: true, port: number }, event.currentTarget)}
        >
          Enable network access
        </Button>
      )}
      {status && (status.active || status.preference.enabled) && (
        <Button
          type="button"
          variant="outline"
          aria-describedby={status.active ? "local-network-clients" : undefined}
          disabled={unavailable}
          onClick={(event) =>
            change({ enabled: false, port: status.preference.port }, event.currentTarget)
          }
        >
          Disable network access
        </Button>
      )}
    </section>
  );
}

import { useEffect, useState } from "react";
import type { PiProfile, PiProfileStatus } from "contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { captureRequestOwner } from "../../platform/http";
import { loadPiProfile } from "../settings-api";

export function PiProfileFields({
  value,
  saved,
  onChange,
  available,
  active,
}: {
  value: PiProfile;
  saved: PiProfile | undefined;
  onChange: (value: PiProfile) => void;
  available: boolean;
  active: boolean;
}) {
  const [result, setResult] = useState<{
    status?: PiProfileStatus;
    error: string;
    ownsRequest: () => boolean;
  }>();
  const [revision, setRevision] = useState(0);
  const savedKey = JSON.stringify(saved);
  useEffect(() => {
    if (!active || !available) return;
    let activeRequest = true;
    const ownsRequest = captureRequestOwner();
    void loadPiProfile().then(
      (result) => {
        if (activeRequest && ownsRequest()) {
          setResult({ status: result, error: "", ownsRequest });
        }
      },
      (failure: unknown) => {
        if (activeRequest && ownsRequest()) {
          setResult({
            error: failure instanceof Error ? failure.message : "Cannot load Pi profile.",
            ownsRequest,
          });
        }
      },
    );
    return () => {
      activeRequest = false;
    };
  }, [active, available, savedKey, revision]);
  const current = available && result?.ownsRequest() ? result : undefined;
  const status = current?.status;
  const error = current?.error;

  return (
    <>
      <Field>
        <FieldLabel htmlFor="pi-profile">Backend Pi profile</FieldLabel>
        <NativeSelect
          id="pi-profile"
          value={value.kind}
          disabled={!available}
          aria-describedby="pi-profile-help"
          onChange={(event) => {
            const kind = event.currentTarget.value;
            if (kind === "shared" || kind === "managed") onChange({ kind });
            else if (kind === "directory") onChange({ kind, path: "" });
          }}
        >
          <option value="shared">Shared Pi profile</option>
          <option value="managed">Goldfinch-managed profile</option>
          <option value="directory">Existing directory</option>
        </NativeSelect>
        <FieldDescription id="pi-profile-help">
          Applies to all chats and workspace sessions on this backend after it restarts. An existing
          directory must be an absolute path on the backend machine.
        </FieldDescription>
      </Field>
      {value.kind === "directory" && (
        <Field>
          <FieldLabel htmlFor="pi-profile-directory">Existing profile directory</FieldLabel>
          <Input
            id="pi-profile-directory"
            value={value.path}
            disabled={!available}
            onChange={(event) => onChange({ kind: "directory", path: event.currentTarget.value })}
          />
        </Field>
      )}
      {status && available && (
        <p role="status">
          Active profile: {status.activeDirectory}.
          {status.environmentOverride
            ? " PI_CODING_AGENT_DIR overrides the saved choice."
            : status.pendingRestart
              ? " Restart the backend to apply the saved choice."
              : " The saved choice is active."}
        </p>
      )}
      {error && active && (
        <p>
          {error}{" "}
          <Button type="button" variant="outline" onClick={() => setRevision((value) => value + 1)}>
            Retry profile status
          </Button>
        </p>
      )}
      <p>
        Credentials, settings, packages and sessions are not copied. Sign-in and trust can differ.
        Explicitly configured session roots may expose sessions from other profiles. Profiles are
        not a security or isolation boundary.
      </p>
    </>
  );
}

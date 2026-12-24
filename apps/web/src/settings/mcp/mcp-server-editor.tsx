import { useRef, useState, type Ref } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { pressOnEnter } from "../../action-shortcuts";
import { announceForeground } from "../../feedback/foreground-announcement";
import {
  parseMcpServerDraft,
  setMcpServerField,
  setMcpToolExposure,
  type McpExposure,
} from "./mcp-server-draft";

const exposures = ["codemode", "deferred", "direct", "hidden"] as const;

// Pi treats "codemode-deferred" as "codemode"; it is shown only where already configured.
function isExposure(value: unknown): value is McpExposure {
  return value === "codemode-deferred" || exposures.some((exposure) => exposure === value);
}

export function McpServerEditor({
  name,
  text,
  isNew,
  disabled,
  nameError,
  nameRef,
  onName,
  onText,
}: {
  name: string;
  text: string;
  isNew: boolean;
  disabled: boolean;
  nameError?: string;
  nameRef?: Ref<HTMLInputElement>;
  onName: (value: string) => void;
  onText: (value: string) => void;
}) {
  const [tool, setTool] = useState("");
  const [toolExposure, setToolExposure] = useState<McpExposure | "default">("default");
  const apply = useRef<HTMLButtonElement>(null);
  let config: Record<string, unknown> | undefined;
  let invalid = "";
  try {
    config = parseMcpServerDraft(text);
  } catch (error) {
    invalid = error instanceof Error ? error.message : "Invalid server configuration.";
  }
  const enabled =
    config?.enabled === undefined
      ? "default"
      : config.enabled === true
        ? "enabled"
        : config.enabled === false
          ? "disabled"
          : "invalid";
  const exposure =
    config?.exposure === undefined
      ? "default"
      : isExposure(config.exposure)
        ? config.exposure
        : "invalid";
  const validToolExposure =
    config?.toolExposure === undefined ||
    (typeof config.toolExposure === "object" &&
      config.toolExposure !== null &&
      !Array.isArray(config.toolExposure));
  const tools =
    typeof config?.toolExposure === "object" &&
    config.toolExposure !== null &&
    !Array.isArray(config.toolExposure)
      ? Object.entries(config.toolExposure)
      : [];
  return (
    <FieldGroup>
      <Field data-invalid={Boolean(nameError) || undefined}>
        <FieldLabel htmlFor="mcp-server-name">Server name</FieldLabel>
        <Input
          ref={nameRef}
          id="mcp-server-name"
          value={name}
          disabled={disabled || !isNew}
          aria-invalid={Boolean(nameError) || undefined}
          aria-describedby={
            nameError ? "mcp-server-name-error" : isNew ? "mcp-server-name-help" : undefined
          }
          onChange={(event) => onName(event.currentTarget.value)}
        />
        {isNew && (
          <FieldDescription id="mcp-server-name-help">
            Use only letters, digits, _ and -.
          </FieldDescription>
        )}
        {nameError && <p id="mcp-server-name-error">{nameError}</p>}
      </Field>
      <Field data-invalid={Boolean(invalid) || undefined}>
        <FieldLabel htmlFor="mcp-server-json">Server configuration (JSON)</FieldLabel>
        <Textarea
          id="mcp-server-json"
          value={text}
          disabled={disabled}
          aria-invalid={Boolean(invalid) || undefined}
          aria-describedby={
            invalid ? "mcp-server-json-help mcp-server-json-error" : "mcp-server-json-help"
          }
          onChange={(event) => onText(event.currentTarget.value)}
        />
        <FieldDescription id="mcp-server-json-help">
          Edit Pi's stdio fields (command, args, env, cwd), HTTP fields (url, headers, oauth), and
          other supported settings here. This text can contain credentials. Project overrides may
          contain only enabled, exposure, and toolExposure.
        </FieldDescription>
        {invalid && <p id="mcp-server-json-error">{invalid}</p>}
      </Field>
      <Field>
        <FieldLabel htmlFor="mcp-server-enabled">Configured enabled state</FieldLabel>
        <NativeSelect
          id="mcp-server-enabled"
          value={enabled}
          disabled={disabled || !config}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === "default" || value === "enabled" || value === "disabled")
              onText(
                setMcpServerField(
                  text,
                  "enabled",
                  value === "default" ? undefined : value === "enabled",
                ),
              );
          }}
        >
          <option value="default">Default or inherited</option>
          <option value="enabled">Enabled</option>
          <option value="disabled">Disabled</option>
          {enabled === "invalid" && <option value="invalid">Invalid value in JSON</option>}
        </NativeSelect>
      </Field>
      <Field>
        <FieldLabel htmlFor="mcp-server-exposure">Server exposure</FieldLabel>
        <NativeSelect
          id="mcp-server-exposure"
          value={exposure}
          disabled={disabled || !config}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === "default" || isExposure(value))
              onText(setMcpServerField(text, "exposure", value === "default" ? undefined : value));
          }}
        >
          <option value="default">Default or inherited</option>
          {exposures.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
          {exposure === "codemode-deferred" && (
            <option value={exposure}>codemode-deferred (same as codemode)</option>
          )}
          {exposure === "invalid" && <option value="invalid">Invalid value in JSON</option>}
        </NativeSelect>
      </Field>
      <Field>
        <FieldLabel htmlFor="mcp-tool-name">Original server tool name</FieldLabel>
        <Input
          id="mcp-tool-name"
          value={tool}
          disabled={disabled || !config}
          aria-describedby="mcp-tool-name-help"
          onChange={(event) => setTool(event.currentTarget.value)}
          onKeyDown={(event) => pressOnEnter(event, apply.current)}
        />
        <FieldDescription id="mcp-tool-name-help">
          Use the name supplied by the MCP server, not a normalized registered tool name.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="mcp-tool-exposure">Tool exposure</FieldLabel>
        <NativeSelect
          id="mcp-tool-exposure"
          value={toolExposure}
          disabled={disabled || !config}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === "default" || isExposure(value)) setToolExposure(value);
          }}
        >
          <option value="default">Remove override</option>
          {exposures.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </NativeSelect>
        <Button
          ref={apply}
          type="button"
          variant="outline"
          disabled={disabled || !config || !validToolExposure || !tool}
          onClick={() => {
            onText(
              setMcpToolExposure(text, tool, toolExposure === "default" ? undefined : toolExposure),
            );
            announceForeground(
              toolExposure === "default"
                ? `Tool exposure override for ${tool} cleared in the draft.`
                : `Tool exposure for ${tool} updated in the draft.`,
            );
          }}
        >
          Apply tool exposure
        </Button>
      </Field>
      {!validToolExposure && <p>Tool exposure must be a JSON object.</p>}
      {tools.length > 0 && (
        <FieldDescription>
          Configured tool overrides:{" "}
          {tools
            .map(([name, value]) => `${name}: ${typeof value === "string" ? value : "invalid"}`)
            .join(", ")}
          .
        </FieldDescription>
      )}
    </FieldGroup>
  );
}

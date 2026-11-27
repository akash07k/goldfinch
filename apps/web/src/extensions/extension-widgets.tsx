import type { ReactNode } from "react";
import type { ConversationState } from "contracts";
import { FieldGroup } from "@/components/ui/field";

type Widgets = NonNullable<NonNullable<ConversationState["session"]>["extensionUI"]>["widgets"];

function WidgetList({
  widgets,
  placement,
}: {
  widgets: Widgets;
  placement: Widgets[number]["placement"];
}) {
  const items = widgets.filter((widget) => widget.placement === placement);
  if (!items.length) return null;
  return (
    <section
      aria-label={`Extension widgets ${placement === "aboveEditor" ? "above" : "below"} composer`}
    >
      {items.map((widget) => (
        <div key={widget.key} className="whitespace-pre-wrap">
          {widget.lines.join("\n")}
        </div>
      ))}
    </section>
  );
}

export function ExtensionWidgets({
  widgets = [],
  children,
}: {
  widgets?: Widgets;
  children: ReactNode;
}) {
  return (
    <>
      <WidgetList widgets={widgets} placement="aboveEditor" />
      <FieldGroup>{children}</FieldGroup>
      <WidgetList widgets={widgets} placement="belowEditor" />
    </>
  );
}

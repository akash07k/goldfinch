import {
  questionFormEntries,
  questionFormOptions,
  type QuestionForm,
  type QuestionFormAnswer,
  type QuestionFormField,
  type QuestionFormResponse,
} from "contracts";

type Session = { sessionId: string; name?: string; cwd: string };

// Indented continuation lines cannot pass for another labelled line.
function indented(value: string) {
  return value.replaceAll("\n", "\n    ");
}

function labelled(label: string, value: string) {
  return `${label}: ${indented(value)}`;
}

function choice(field: QuestionFormField, value: string) {
  const label = questionFormOptions(field)?.find((option) => option.value === value)?.label;
  return label === undefined || label === value ? value : `${label} (value: ${value})`;
}

function answerType(field: QuestionFormField) {
  if (field.type === "array") return "Choose any number";
  if (field.type === "boolean") return "Yes or no";
  if (field.type === "number") return "Number";
  if (field.type === "integer") return "Whole number";
  return questionFormOptions(field) ? "Choose one" : "Text";
}

function plainValue(field: QuestionFormField, value: string | number | boolean | string[]) {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.map((item) => choice(field, item)).join("; ");
  return choice(field, String(value));
}

function answerText(field: QuestionFormField, answer: QuestionFormAnswer) {
  if (answer.kind === "skipped") return "Skipped";
  if (answer.kind === "custom") return `Own answer: ${answer.text}`;
  if (answer.kind !== "multi") return plainValue(field, answer.value);
  const own = answer.custom === undefined ? [] : [`Own answer: ${answer.custom}`];
  return (
    [...answer.values.map((value) => choice(field, value)), ...own].join("; ") || "Nothing selected"
  );
}

function fieldText(
  number: number,
  key: string,
  field: QuestionFormField,
  answer: QuestionFormAnswer | undefined,
) {
  const lines = [`${number}. ${indented(field.title || key)}`];
  if (field.description) lines.push(labelled("Description", field.description));
  if (field.context !== undefined) lines.push(labelled("Field context", field.context));
  lines.push(`Answer type: ${answerType(field)}`);
  if (field.validation?.required) lines.push("Required");
  if (field.validation?.strict) lines.push("Only the listed choices are allowed");
  if (field.allowComment) lines.push("Comments are allowed");
  const options = questionFormOptions(field);
  if (options)
    lines.push(
      "Choices:",
      ...options.map((option) => {
        const recommended = option.recommended ? " (recommended)" : "";
        const description = option.description ? `. ${option.description}` : "";
        return `- ${indented(`${choice(field, option.value)}${recommended}${description}`)}`;
      }),
    );
  if (field.default !== undefined)
    lines.push(labelled("Default", plainValue(field, field.default)));
  if (answer) {
    lines.push(labelled("Answer", answerText(field, answer)));
    if ("comment" in answer && answer.comment !== undefined)
      lines.push(labelled("Comment", answer.comment));
  }
  return lines.join("\n");
}

export function describeRelay(
  details: { source: Session; destination: Session; question: { form: QuestionForm } },
  response?: QuestionFormResponse,
) {
  const session = (label: string, { name, cwd, sessionId }: Session) =>
    [
      labelled(label, name || "Untitled session"),
      labelled("Folder", cwd),
      labelled("Session ID", sessionId),
    ].join("\n");
  const { form } = details.question;
  const fields = questionFormEntries(form).map(([key, field], index) =>
    fieldText(
      index + 1,
      key,
      field,
      response?.outcome === "answered" ? response.answers[key] : undefined,
    ),
  );
  return [
    session("Source session", details.source),
    session("Destination session", details.destination),
    labelled("Question", form.message),
    ...(form.context !== undefined ? [labelled("Question context", form.context)] : []),
    ...fields,
    ...(response && response.outcome !== "answered"
      ? [`Answer: ${response.outcome === "declined" ? "Declined to answer" : "Cancelled"}`]
      : []),
  ].join("\n\n");
}

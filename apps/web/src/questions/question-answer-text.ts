import { questionFormOptions, type QuestionFormAnswer, type QuestionFormField } from "contracts";

export function questionAnswerText(field: QuestionFormField, answer: QuestionFormAnswer) {
  const options = questionFormOptions(field);
  const label = (value: string) =>
    options?.find((option) => option.value === value)?.label ?? value;
  switch (answer.kind) {
    case "skipped":
      return "Skipped";
    case "selected":
      return label(answer.value) || "(Empty value)";
    case "custom":
      return answer.text || "(Empty custom answer)";
    case "value":
      if (typeof answer.value === "boolean") return answer.value ? "Yes" : "No";
      return String(answer.value) || "(Empty value)";
    case "multi": {
      const values = answer.values.map((value) => label(value) || "(Empty value)");
      if (answer.custom !== undefined) values.push(answer.custom || "(Empty custom answer)");
      return values.length ? values.join(", ") : "(No options selected)";
    }
  }
}

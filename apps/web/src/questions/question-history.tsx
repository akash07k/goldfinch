import { questionFormOptions } from "contracts";
import { questionAnswerText } from "./question-answer-text";
import type { QuestionHistoryData } from "./question-history-data";

export function QuestionHistory({ form, response }: QuestionHistoryData) {
  return (
    <section aria-label={`Recorded questions: ${form.message}`}>
      <h3>{form.message}</h3>
      {response.outcome !== "answered" && <p>Outcome: {response.outcome}</p>}
      {Object.entries(form.requestedSchema.properties).map(([name, field]) => {
        const answer = response.outcome === "answered" ? response.answers[name] : undefined;
        const options = questionFormOptions(field);
        return (
          <section key={name}>
            <h4>{field.title || name || "Question"}</h4>
            {field.description && <p>{field.description}</p>}
            {options && (
              <ul>
                {options.map((option) => (
                  <li key={option.value}>
                    {option.label}
                    {option.recommended ? " (Recommended)" : ""}
                    {option.description ? `: ${option.description}` : ""}
                  </li>
                ))}
              </ul>
            )}
            {answer && <p>Answer: {questionAnswerText(field, answer)}</p>}
            {answer && "comment" in answer && answer.comment !== undefined && (
              <p>Comment: {answer.comment}</p>
            )}
          </section>
        );
      })}
    </section>
  );
}

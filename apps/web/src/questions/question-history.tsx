import type { QuestionHistoryData } from "./question-history-data";

export function QuestionHistory({ request, answers }: QuestionHistoryData) {
  return (
    <section aria-label={`Recorded questions: ${request.title}`}>
      <h3>{request.title}</h3>
      {!answers && <p>Canceled or interrupted.</p>}
      {request.questions.map((question, index) => {
        const answer = answers?.[index];
        return (
          <section key={index}>
            <h4>
              Question {index + 1} of {request.questions.length}: {question.question}
            </h4>
            {question.context && <p>{question.context}</p>}
            {question.kind !== "text" && (
              <ul>
                {question.options.map((option) => (
                  <li key={option.label}>
                    {option.label}
                    {option.recommended ? " (Recommended)" : ""}
                    {option.description ? `: ${option.description}` : ""}
                  </li>
                ))}
              </ul>
            )}
            {answer?.selected.length ? <p>Selected: {answer.selected.join(", ")}</p> : null}
            {answer?.custom.trim() ? <p>Custom answer: {answer.custom}</p> : null}
            {answer?.comment.trim() ? <p>Comment: {answer.comment}</p> : null}
            {answer?.skipped && <p>Skipped</p>}
          </section>
        );
      })}
    </section>
  );
}

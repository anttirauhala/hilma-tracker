/** Renders the plain-text AI summary as paragraphs and simple bullet lines. */
export function SummaryText({ text }: { text: string }) {
  const lines = text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  return (
    <div className="space-y-2.5 text-[15px] leading-relaxed text-slate-700">
      {lines.map((line, index) => {
        if (/^[-•*]\s+/.test(line)) {
          return (
            <p key={index} className="flex gap-2 pl-1">
              <span className="text-indigo-500">•</span>
              <span>{line.replace(/^[-•*]\s+/, '')}</span>
            </p>
          );
        }
        return <p key={index}>{line}</p>;
      })}
    </div>
  );
}

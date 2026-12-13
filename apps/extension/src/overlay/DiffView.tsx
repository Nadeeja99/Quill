import type { DiffPart } from '../core/diff';

/** A rewrite shown as changes to the original: removed text struck out, added text marked. */
export function DiffView({ parts }: { parts: readonly DiffPart[] }) {
  return (
    <div className="diff" data-testid="quill-diff">
      {parts.map((part, index) => {
        if (part.op === 'delete') return <del key={index}>{part.text}</del>;
        if (part.op === 'insert') return <ins key={index}>{part.text}</ins>;
        return <span key={index}>{part.text}</span>;
      })}
    </div>
  );
}

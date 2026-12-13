import type { Suggestion, SuggestionType } from '@quill/shared';
import { underlineKind } from './underlines';

const TYPE_LABELS: Record<SuggestionType, string> = {
  spelling: 'Spelling',
  grammar: 'Grammar',
  punctuation: 'Punctuation',
  clarity: 'Clarity',
  style: 'Style',
};

/** Makes leading/trailing spaces visible, so " ," -> "," is not shown as "," -> ",". */
function showWhitespace(text: string): string {
  return text.replace(/^ +| +$/g, (spaces) => '\u2423'.repeat(spaces.length));
}

export interface CardProps {
  suggestion: Suggestion;
  onApply: () => void;
  onIgnore: () => void;
  /** Given for a misspelled single word: adds it to the personal dictionary. */
  onAddToDictionary?: (() => void) | undefined;
}

export function Card({ suggestion, onApply, onIgnore, onAddToDictionary }: CardProps) {
  const removes = suggestion.replacement === '';
  return (
    <>
      <div className="card-header">
        <span className={`dot ${underlineKind(suggestion.type)}`} />
        {TYPE_LABELS[suggestion.type]}
      </div>
      <p className="card-explanation">{suggestion.explanation}</p>
      <div className="card-fix">
        <span className="card-original">{showWhitespace(suggestion.original)}</span>
        <span className="card-arrow" aria-hidden="true">
          →
        </span>
        <button
          type="button"
          className="apply"
          data-testid="quill-apply"
          aria-label={
            removes
              ? `Remove “${suggestion.original}”`
              : `Replace “${suggestion.original}” with “${suggestion.replacement}”`
          }
          onClick={onApply}
        >
          {removes ? 'Remove' : showWhitespace(suggestion.replacement)}
        </button>
      </div>
      <div className="card-actions">
        <button type="button" className="secondary" data-testid="quill-ignore" onClick={onIgnore}>
          Ignore
        </button>
        {onAddToDictionary && (
          <button
            type="button"
            className="secondary"
            data-testid="quill-add-word"
            onClick={onAddToDictionary}
          >
            Add to dictionary
          </button>
        )}
      </div>
    </>
  );
}

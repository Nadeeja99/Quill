import { REWRITE_TONES, type RewriteTone, type Suggestion, type ToneLabel } from '@quill/shared';
import { useState } from 'react';
import type { RewriteState, ToneState } from '../core/assistant';
import type { SessionStatus } from '../core/session';
import { DiffView } from './DiffView';
import { underlineKind } from './underlines';

const TONE_NAMES: Record<ToneLabel | RewriteTone, string> = {
  formal: 'Formal',
  friendly: 'Friendly',
  confident: 'Confident',
  unsure: 'Unsure',
  blunt: 'Blunt',
  neutral: 'Neutral',
  concise: 'Concise',
  diplomatic: 'Diplomatic',
  persuasive: 'Persuasive',
};

export interface PanelProps {
  suggestions: readonly Suggestion[];
  status: SessionStatus;
  tone: ToneState;
  rewrite: RewriteState;
  onApply: (id: string) => void;
  onIgnore: (id: string) => void;
  onRewrite: (tone: RewriteTone) => void;
  onDiscardRewrite: () => void;
  onAcceptRewrite: () => void;
  onClose: () => void;
}

function SuggestionList({
  suggestions,
  status,
  onApply,
  onIgnore,
}: Pick<PanelProps, 'suggestions' | 'status' | 'onApply' | 'onIgnore'>) {
  if (suggestions.length === 0) {
    const message =
      status === 'error'
        ? 'Quill cannot reach its API.'
        : status === 'checking'
          ? 'Checking…'
          : 'No suggestions.';
    return <p className="muted">{message}</p>;
  }
  return (
    <ul className="suggestions">
      {suggestions.map((suggestion) => (
        <li key={suggestion.id} data-testid="quill-panel-suggestion">
          <div className="suggestion-fix">
            <span className={`dot ${underlineKind(suggestion.type)}`} />
            <span className="card-original">{suggestion.original}</span>
            <span className="card-arrow" aria-hidden="true">
              →
            </span>
            <button
              type="button"
              className="apply"
              data-testid="quill-panel-apply"
              onClick={() => {
                onApply(suggestion.id);
              }}
            >
              {suggestion.replacement === '' ? 'Remove' : suggestion.replacement}
            </button>
            <button
              type="button"
              className="secondary push-right"
              onClick={() => {
                onIgnore(suggestion.id);
              }}
            >
              Ignore
            </button>
          </div>
          <p className="suggestion-explanation">{suggestion.explanation}</p>
        </li>
      ))}
    </ul>
  );
}

function ToneSection({ tone }: { tone: ToneState }) {
  switch (tone.status) {
    case 'ready':
      return (
        <div className="tones" data-testid="quill-tones">
          {tone.tones.map(({ label, score }) => (
            <span key={label} className="tone">
              {TONE_NAMES[label]} <span className="tone-score">{Math.round(score * 100)}%</span>
            </span>
          ))}
        </div>
      );
    case 'short':
      return <p className="muted">Write a little more to see the tone.</p>;
    case 'error':
      return <p className="muted">Tone is not available. The Quill API needs an LLM key.</p>;
    default:
      return <p className="muted">Reading the tone…</p>;
  }
}

function RewriteSection({
  rewrite,
  onRewrite,
  onDiscardRewrite,
  onAcceptRewrite,
}: Pick<PanelProps, 'rewrite' | 'onRewrite' | 'onDiscardRewrite' | 'onAcceptRewrite'>) {
  const [menuOpen, setMenuOpen] = useState(false);

  if (rewrite.status === 'loading') {
    return (
      <div className="row">
        <span className="muted">Rewriting as {TONE_NAMES[rewrite.tone].toLowerCase()}…</span>
        <button type="button" className="secondary push-right" onClick={onDiscardRewrite}>
          Cancel
        </button>
      </div>
    );
  }

  if (rewrite.status === 'preview') {
    return (
      <>
        <p className="muted">
          {TONE_NAMES[rewrite.tone]} rewrite. Nothing changes until you replace the text.
        </p>
        <DiffView parts={rewrite.diff} />
        {rewrite.notes !== null && <p className="notes">{rewrite.notes}</p>}
        <div className="row">
          <button
            type="button"
            className="apply"
            data-testid="quill-rewrite-accept"
            onClick={onAcceptRewrite}
          >
            Replace text
          </button>
          <button
            type="button"
            className="secondary"
            data-testid="quill-rewrite-discard"
            onClick={onDiscardRewrite}
          >
            Discard
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      {rewrite.status === 'unchanged' && (
        <p className="muted" data-testid="quill-rewrite-message">
          This already reads as {TONE_NAMES[rewrite.tone].toLowerCase()}. Nothing to change.
        </p>
      )}
      {rewrite.status === 'error' && (
        <p className="error-text" data-testid="quill-rewrite-message">
          {rewrite.message}
        </p>
      )}
      <div className="menu-anchor">
        <button
          type="button"
          className="menu-button"
          data-testid="quill-rewrite-menu"
          aria-haspopup="listbox"
          aria-expanded={menuOpen}
          onClick={() => {
            setMenuOpen(!menuOpen);
          }}
        >
          Rewrite as… <span aria-hidden="true">▾</span>
        </button>
        {menuOpen && (
          <ul className="menu" role="listbox" aria-label="Tone">
            {REWRITE_TONES.map((tone) => (
              <li key={tone} role="option" aria-selected="false">
                <button
                  type="button"
                  className="menu-item"
                  data-testid={`quill-rewrite-${tone}`}
                  onClick={() => {
                    setMenuOpen(false);
                    onRewrite(tone);
                  }}
                >
                  {TONE_NAMES[tone]}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

export function Panel(props: PanelProps) {
  const count = props.suggestions.length;
  return (
    <>
      <div className="panel-header">
        <span className="panel-title">Quill</span>
        <span className="muted">{count === 1 ? '1 suggestion' : `${count} suggestions`}</span>
        <button
          type="button"
          className="secondary push-right"
          data-testid="quill-panel-close"
          aria-label="Close"
          onClick={props.onClose}
        >
          ✕
        </button>
      </div>
      <div className="panel-body">
        <section>
          <h2>Suggestions</h2>
          <SuggestionList
            suggestions={props.suggestions}
            status={props.status}
            onApply={props.onApply}
            onIgnore={props.onIgnore}
          />
        </section>
        <section>
          <h2>Tone</h2>
          <ToneSection tone={props.tone} />
        </section>
        <section>
          <h2>Rewrite</h2>
          <RewriteSection
            rewrite={props.rewrite}
            onRewrite={props.onRewrite}
            onDiscardRewrite={props.onDiscardRewrite}
            onAcceptRewrite={props.onAcceptRewrite}
          />
        </section>
      </div>
    </>
  );
}

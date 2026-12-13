// Styles for everything inside the overlay's shadow root. Kept as a string so the
// content script injects nothing into the host page's own stylesheets.
export const OVERLAY_CSS = `
:host {
  all: initial;
}
.layer {
  position: fixed;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  overflow: visible;
  pointer-events: none;
}
.underline {
  position: fixed;
  height: 2px;
  border-radius: 1px;
  pointer-events: none;
}
.underline.error {
  background: #e5484d;
}
.underline.advice {
  background: #3e63dd;
}
.underline.active {
  height: 3px;
}
.card {
  position: fixed;
  box-sizing: border-box;
  width: 300px;
  max-width: calc(100vw - 16px);
  padding: 12px;
  border: 1px solid #d9d9e0;
  border-radius: 10px;
  background: #ffffff;
  color: #1c2024;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.18);
  font: 13px/1.45 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  pointer-events: auto;
  text-align: left;
}
.card-header {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #60646c;
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.dot.error {
  background: #e5484d;
}
.dot.advice {
  background: #3e63dd;
}
.card-explanation {
  margin: 0 0 10px;
}
.card-fix {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 10px;
}
.card-original {
  color: #60646c;
  text-decoration: line-through;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.card-arrow {
  color: #60646c;
}
button {
  font: inherit;
  cursor: pointer;
  border-radius: 6px;
}
button:focus-visible {
  outline: 2px solid #3e63dd;
  outline-offset: 1px;
}
.apply {
  padding: 4px 10px;
  border: 1px solid #2b9a66;
  background: #30a46c;
  color: #ffffff;
  font-weight: 600;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  text-align: left;
}
.apply:hover {
  background: #2b9a66;
}
.card-actions {
  display: flex;
  gap: 8px;
  border-top: 1px solid #e8e8ec;
  padding-top: 8px;
}
.secondary {
  padding: 3px 8px;
  border: 1px solid transparent;
  background: transparent;
  color: #60646c;
}
.secondary:hover {
  background: #f0f0f3;
  color: #1c2024;
}
[hidden] {
  display: none !important;
}
.badge {
  position: fixed;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid rgba(0, 0, 0, 0.12);
  border-radius: 50%;
  color: #ffffff;
  font: 600 11px/1 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
  opacity: 0.92;
  pointer-events: auto;
}
.badge:hover,
.badge[aria-expanded='true'] {
  opacity: 1;
}
.badge.has-suggestions {
  background: #e5484d;
}
.badge.clear {
  background: #30a46c;
}
.badge.checking,
.badge.error {
  background: #8b8d98;
}
.panel {
  position: fixed;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 340px;
  max-width: calc(100vw - 16px);
  max-height: min(460px, calc(100vh - 16px));
  border: 1px solid #d9d9e0;
  border-radius: 10px;
  background: #ffffff;
  color: #1c2024;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.18);
  font: 13px/1.45 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  pointer-events: auto;
  text-align: left;
}
.panel-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 8px 8px 12px;
  border-bottom: 1px solid #e8e8ec;
}
.panel-title {
  font-weight: 700;
}
.panel-body {
  overflow-y: auto;
  padding: 0 12px 12px;
}
.panel h2 {
  margin: 12px 0 6px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #60646c;
}
.panel p {
  margin: 0 0 8px;
}
.muted {
  color: #60646c;
}
.error-text {
  color: #ce2c31;
}
.notes {
  color: #60646c;
  font-style: italic;
}
.push-right {
  margin-left: auto;
}
.row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.suggestions {
  margin: 0;
  padding: 0;
  list-style: none;
}
.suggestions li {
  padding: 6px 0;
  border-top: 1px solid #f0f0f3;
}
.suggestions li:first-child {
  border-top: 0;
  padding-top: 0;
}
.suggestion-fix {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.suggestion-fix .dot {
  flex: none;
}
.panel .suggestion-explanation {
  margin: 4px 0 0;
  color: #60646c;
  font-size: 12px;
}
.tones {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.tone {
  padding: 2px 8px;
  border-radius: 999px;
  background: #edf2fe;
  color: #3a5bc7;
  font-weight: 600;
}
.tone-score {
  font-weight: 400;
  opacity: 0.8;
}
.menu-anchor {
  position: relative;
}
.menu-button {
  padding: 5px 10px;
  border: 1px solid #cdced6;
  background: #ffffff;
  color: #1c2024;
}
.menu-button:hover {
  background: #f0f0f3;
}
.menu {
  margin: 4px 0 0;
  padding: 4px;
  list-style: none;
  border: 1px solid #d9d9e0;
  border-radius: 8px;
}
.menu-item {
  display: block;
  width: 100%;
  padding: 5px 8px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
}
.menu-item:hover {
  background: #f0f0f3;
}
.diff {
  max-height: 180px;
  margin: 0 0 8px;
  padding: 8px;
  overflow-y: auto;
  border: 1px solid #e8e8ec;
  border-radius: 6px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.diff del {
  background: #ffe5e5;
  color: #ce2c31;
  text-decoration: line-through;
}
.diff ins {
  background: #ddf3e4;
  color: #18794e;
  text-decoration: none;
}
@media (prefers-color-scheme: dark) {
  .card,
  .panel {
    border-color: #363a3f;
    background: #18191b;
    color: #edeef0;
  }
  .panel-header,
  .suggestions li,
  .diff,
  .menu {
    border-color: #2e3135;
  }
  .panel h2,
  .muted,
  .notes,
  .panel .suggestion-explanation {
    color: #b0b4ba;
  }
  .error-text {
    color: #ff9592;
  }
  .tone {
    background: #1f2d5c;
    color: #9eb1ff;
  }
  .menu-button {
    border-color: #43484e;
    background: #212225;
    color: #edeef0;
  }
  .menu-button:hover,
  .menu-item:hover {
    background: #272a2d;
  }
  .diff del {
    background: #3b1219;
    color: #ff9592;
  }
  .diff ins {
    background: #132d21;
    color: #3dd68c;
  }
  .card-header,
  .card-original,
  .card-arrow,
  .secondary {
    color: #b0b4ba;
  }
  .card-actions {
    border-top-color: #2e3135;
  }
  .secondary:hover {
    background: #272a2d;
    color: #edeef0;
  }
}
`;

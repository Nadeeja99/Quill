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
@media (prefers-color-scheme: dark) {
  .card {
    border-color: #363a3f;
    background: #18191b;
    color: #edeef0;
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

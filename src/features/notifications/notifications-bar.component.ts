import { html, nothing } from "lit-html";
import { BehaviorSubject, combineLatest, fromEvent, map, tap } from "rxjs";
import { formatClockTime, isEditableTarget } from "../../shared/format";
import { component, observe, withEffect } from "../../ui-kit";
import type { NotificationBus } from "./notification-bus";
import "./notifications-bar.component.css";

export interface NotificationsBarProps {
  readonly bus: NotificationBus;
}

/**
 * Self-contained footer status bar & expandable notification log.
 * Owns its drawer open/close state locally and closes on Escape.
 */
export const NotificationsBar = component((props: NotificationsBarProps) => {
  const open$ = new BehaviorSubject(false);
  const toggle = () => open$.next(!open$.value);

  const escapeEffect$ = fromEvent<KeyboardEvent>(window, "keydown").pipe(
    tap((event) => {
      if (event.key !== "Escape" || !open$.value) return;
      if (isEditableTarget(event.target) || document.querySelector("dialog[open]")) return;
      open$.next(false);
      event.stopImmediatePropagation();
    }),
  );

  const drawerView$ = combineLatest([open$, props.bus.items$]).pipe(
    map(([open, items]) => {
      if (!open) return nothing;
      return html`
        <div class="drawer">
          <div class="drawer-head">
            <strong>Notifications (${items.length})</strong>
            <div class="drawer-actions">
              ${items.length > 0 ? html`<button type="button" @click=${() => props.bus.clear()}>Clear</button>` : nothing}
              <button type="button" class="btn-icon" title="Close notifications" @click=${() => open$.next(false)}>×</button>
            </div>
          </div>
          ${
            items.length === 0
              ? html`<p class="muted drawer-empty">No messages yet.</p>`
              : html`
                  <ul class="notification-list">
                    ${items.map(
                      (item) => html`
                        <li class=${item.kind === "error" ? "is-error" : ""}>
                          <span class="mono muted">${formatClockTime(item.timestampMs)}</span>
                          <span>${item.text}</span>
                        </li>
                      `,
                    )}
                  </ul>
                `
          }
        </div>
      `;
    }),
  );

  const latestView$ = combineLatest([props.bus.items$, open$]).pipe(
    map(([items, expanded]) => {
      const latest = items[0] ?? null;
      if (!latest) {
        return html`
          <button type="button" class="status-btn muted" aria-expanded=${String(expanded)} title="Click to expand notification history" @click=${toggle}>
            <span>${expanded ? "▾" : "▴"}</span>
            <span>Ready</span>
          </button>
        `;
      }
      return html`
        <button
          type="button"
          class=${latest.kind === "error" ? "status-btn is-error" : "status-btn"}
          aria-expanded=${String(expanded)}
          title=${`${latest.text} — click to ${expanded ? "collapse" : "expand"} message history (${items.length})`}
          @click=${toggle}
        >
          <span class="muted">${expanded ? "▾" : "▴"}</span>
          <span class="status-text">${latest.text}</span>
          ${items.length > 1 ? html`<span class="mono muted">(${items.length})</span>` : nothing}
        </button>
      `;
    }),
  );

  const template = html`
    <footer class="notifications-bar">
      ${observe(drawerView$)}
      <div class="bar-row">${observe(latestView$)}</div>
    </footer>
  `;

  return withEffect(template, escapeEffect$);
});

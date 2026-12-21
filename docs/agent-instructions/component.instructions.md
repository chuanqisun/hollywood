---
applyTo: "**/*.component.ts"
---

# Component Guide

Build reactive UI components with RxJS and `lit-html` using three primitives from `ui-kit`:

- `component(renderFn)` — defines a reusable component with isolated per-instance state.
- `observe(stream$)` — binds an RxJS observable to text, attributes, properties, or child templates. Streams with an initial value (such as `BehaviorSubject` or `startWith`) render immediately, and subscriptions clean up automatically on unmount.
- `withEffect(template, ...effects$)` — runs one or more side-effect streams while the component is mounted and unsubscribes automatically on unmount.

The examples below form a composable set of orthogonal building blocks — each introduces one capability and composes directly into the final `App`:

1. **Pure presentation** (`EmptyState`, `Badge`) — static markup and immutable props
2. **Reactive display** (`TaskProgress`) — `observe()` with derived streams
3. **Local state & effects** (`FocusTimer`) — `BehaviorSubject`, `Subject`, and multiple mounted effects
4. **Controlled children** (`FilterButton`, `TaskRow`) — streams down, callbacks up
5. **Dynamic structure** (`TaskList`) — keyed lists (`repeat`) and conditional switching
6. **Composition** (`App`) — hoisting shared state and assembling the whole screen

All examples assume standard imports:

```typescript
import { html, nothing } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { BehaviorSubject, EMPTY, Subject, combineLatest, interval, map, switchMap, tap, type Observable } from "rxjs";
import { component, observe, withEffect } from "./ui-kit";

type Task = { id: string; title: string; done: boolean };
type Filter = "all" | "active" | "done";
```

---

## 1. Pure Presentation (Static & Immutable Props)

Use `component(() => ...)` when a component needs no props, and snapshot props for immutable data that will not change over the component's lifetime.

```typescript
const EmptyState = component(() => html`<p class="empty-state">No tasks to show.</p>`);

const Badge = component((props: { label: string }) => html`<span class="badge">${props.label}</span>`);
```

---

## 2. Reactive Display (`observe` & Derived Streams)

Pass observables as props when data changes over time. Bind `observe()` directly to the exact text or attribute it updates, and keep `map` / `combineLatest` derivations scoped to that binding.

```typescript
const TaskProgress = component((props: { done$: Observable<number>; total$: Observable<number> }) => {
  const counts$ = combineLatest([props.done$, props.total$]);
  const label$ = counts$.pipe(map(([done, total]) => `${done} / ${total} done`));
  const class$ = counts$.pipe(map(([done, total]) => (total > 0 && done === total ? "progress is-complete" : "progress")));

  return html`<span class=${observe(class$)}>${observe(label$)}</span>`;
});
```

---

## 3. Local State & Mounted Effects (`withEffect`)

Structure stateful components into four parts: **state**, **actions**, **effects**, and **template**. Pass all effects directly to `withEffect(template, ...effects$)` — long-lived streams (like timers or subscriptions) start on mount and clean up automatically on unmount.

```typescript
const FocusTimer = component((props: { label: string }) => {
  // 1. Internal state
  const seconds$ = new BehaviorSubject(0);
  const running$ = new BehaviorSubject(false);

  // 2. Actions
  const toggle$ = new Subject<void>();
  const reset$ = new Subject<void>();

  // 3. Effects
  const toggleEffect$ = toggle$.pipe(tap(() => running$.next(!running$.value)));
  const resetEffect$ = reset$.pipe(tap(() => seconds$.next(0)));
  const tickEffect$ = running$.pipe(
    switchMap((running) => (running ? interval(1000) : EMPTY)),
    tap(() => seconds$.next(seconds$.value + 1)),
  );

  // 4. Template + mounted effects
  const template = html`
    <div class="focus-timer">
      ${Badge({ label: props.label })}
      <span>${observe(seconds$)}s</span>
      <button @click=${() => toggle$.next()}>${observe(running$.pipe(map((on) => (on ? "Pause" : "Start"))))}</button>
      <button ?disabled=${observe(seconds$.pipe(map((s) => s === 0)))} @click=${() => reset$.next()}>Reset</button>
    </div>
  `;

  return withEffect(template, toggleEffect$, resetEffect$, tickEffect$);
});
```

Each mounted occurrence keeps its own independent state (e.g., `${FocusTimer({ label: "Focus" })} ${FocusTimer({ label: "Break" })}`).

---

## 4. Controlled Children (Streams Down, Callbacks Up)

When the parent owns state, pass observables (or immutable items) down and callbacks up. Inline callbacks from the parent never reset a child's state and always invoke the latest handler — whether invoked inside a wrapper or bound directly like `@click=${props.onRemove}`.

```typescript
// Reactive prop + parameterized callback
const FilterButton = component((props: { value: Filter; active$: Observable<Filter>; onSelect: (value: Filter) => void }) => {
  const isActive$ = props.active$.pipe(map((active) => active === props.value));

  return html`
    <button
      class=${observe(isActive$.pipe(map((active) => (active ? "is-active" : ""))))}
      ?disabled=${observe(isActive$)}
      @click=${() => props.onSelect(props.value)}
    >
      ${props.value}
    </button>
  `;
});

// Immutable item prop + direct callback bindings
const TaskRow = component((props: { task: Task; onToggle: () => void; onRemove: () => void }) => {
  return html`
    <li class=${props.task.done ? "is-done" : ""}>
      <input type="checkbox" .checked=${props.task.done} @change=${props.onToggle} />
      <span>${props.task.title}</span>
      <button @click=${props.onRemove}>Delete</button>
    </li>
  `;
});
```

---

## 5. Dynamic Structure (Keyed Lists & Conditional Views)

Use `repeat()` with a stable key for dynamic lists so unchanged rows stay mounted, and switch conditionally between components or `nothing` to mount/unmount subtrees cleanly.

```typescript
const TaskList = component((props: { tasks$: Observable<Task[]>; onToggle: (id: string) => void; onRemove: (id: string) => void }) => {
  const list$ = props.tasks$.pipe(
    map((tasks) =>
      tasks.length === 0
        ? EmptyState()
        : html`
            <ul class="task-list">
              ${repeat(
                tasks,
                (task) => task.id,
                (task) =>
                  TaskRow({
                    task,
                    onToggle: () => props.onToggle(task.id),
                    onRemove: () => props.onRemove(task.id),
                  }),
              )}
            </ul>
          `,
    ),
  );

  return html`${observe(list$)}`;
});
```

---

## 6. Composition (Hoisting State & Assembling the Screen)

Hoist shared state to the nearest common parent, derive stable observable props once, and compose the building blocks together:

```typescript
const App = component(() => {
  // 1. Hoisted shared state
  const tasks$ = new BehaviorSubject<Task[]>([
    { id: "1", title: "Write eigen examples", done: false },
    { id: "2", title: "Ship ui-kit", done: true },
  ]);
  const filter$ = new BehaviorSubject<Filter>("all");
  const showTimer$ = new BehaviorSubject(false);

  // 2. Derived streams (defined once so child observable props stay stable)
  const visibleTasks$ = combineLatest([tasks$, filter$]).pipe(
    map(([tasks, filter]) => tasks.filter((t) => (filter === "active" ? !t.done : filter === "done" ? t.done : true))),
  );
  const doneCount$ = tasks$.pipe(map((tasks) => tasks.filter((t) => t.done).length));
  const totalCount$ = tasks$.pipe(map((tasks) => tasks.length));

  // 3. Actions & effects
  const toggleTask$ = new Subject<string>();
  const removeTask$ = new Subject<string>();
  const setFilter$ = new Subject<Filter>();
  const toggleTimer$ = new Subject<void>();

  const toggleTaskEffect$ = toggleTask$.pipe(tap((id) => tasks$.next(tasks$.value.map((t) => (t.id === id ? { ...t, done: !t.done } : t)))));
  const removeTaskEffect$ = removeTask$.pipe(tap((id) => tasks$.next(tasks$.value.filter((t) => t.id !== id))));
  const setFilterEffect$ = setFilter$.pipe(tap((filter) => filter$.next(filter)));
  const toggleTimerEffect$ = toggleTimer$.pipe(tap(() => showTimer$.next(!showTimer$.value)));

  // 4. High-level composition
  const template = html`
    <main class="app">
      <header>
        ${TaskProgress({ done$: doneCount$, total$: totalCount$ })}
        <button @click=${() => toggleTimer$.next()}>${observe(showTimer$.pipe(map((show) => (show ? "Hide Timer" : "Focus Timer"))))}</button>
      </header>

      ${observe(showTimer$.pipe(map((show) => (show ? FocusTimer({ label: "Focus" }) : nothing))))}

      <nav>${(["all", "active", "done"] as const).map((value) => FilterButton({ value, active$: filter$, onSelect: (f) => setFilter$.next(f) }))}</nav>

      ${TaskList({
        tasks$: visibleTasks$,
        onToggle: (id) => toggleTask$.next(id),
        onRemove: (id) => removeTask$.next(id),
      })}
    </main>
  `;

  return withEffect(template, toggleTaskEffect$, removeTaskEffect$, setFilterEffect$, toggleTimerEffect$);
});
```

---

## Rules & Anti-Patterns

### Props & State Lifecycle

- **State persists** as long as a component's non-function props remain unchanged.
- **Changing a non-function prop resets the component** (re-initializing its internal state). Pass an `Observable` for data that changes over time, and define derived observables once rather than creating `.pipe(...)` inline inside a parent stream that re-emits.
- **Inline callbacks are safe**: New function references never reset child state and always call the latest handler (even when destructured or passed directly to `@click=${props.onAction}`).

### Avoid Coarse Template Streams & Parent-Observed Snapshots

Keep `observe()` next to the exact binding it updates, and pass observables directly to children instead of observing them in the parent:

```typescript
// Avoid: combining unrelated state to recreate an entire subtree on every change.
const view$ = combineLatest([tasks$, filter$, showTimer$]).pipe(map(([tasks, filter, showTimer]) => html`<main>...</main>`));
return html`${observe(view$)}`;

// Avoid: observing in the parent only to pass a changing snapshot prop to a child.
const progress$ = doneCount$.pipe(map((done) => SnapshotProgress({ done })));
return html`${observe(progress$)}`;
```

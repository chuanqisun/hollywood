import { html, type TemplateResult } from "lit";
import { Directive, PartType } from "lit/directive.js";
import { getDirectiveClass, isDirectiveResult, isTemplateResult } from "lit/directive-helpers.js";
import { describe, expect, it, vi } from "vitest";
import { component } from "./component";

/**
 * Simulates a single Lit ChildPart slot without a DOM by resolving the directive
 * inside a component's returned TemplateResult and reusing its Directive instance
 * across renders (just as Lit does for expressions in the same template slot).
 */
function createSlot() {
  let instance: Directive | undefined;

  return {
    render(result: TemplateResult): TemplateResult {
      expect(isTemplateResult(result)).toBe(true);
      const directiveResult = result.values[0];
      expect(isDirectiveResult(directiveResult)).toBe(true);

      const DirectiveCtor = getDirectiveClass(directiveResult);
      expect(DirectiveCtor).toBeDefined();

      if (!instance || instance.constructor !== DirectiveCtor) {
        instance = new DirectiveCtor!({ type: PartType.CHILD });
      }
      const { values } = directiveResult as { values: unknown[] };
      return instance.render(...values) as TemplateResult;
    },
  };
}

describe("component", () => {
  it("renders a no-props component once and memoizes across re-renders in the same slot", () => {
    const factory = vi.fn(() => html`<div>static</div>`);
    const Static = component(factory);
    const slot = createSlot();

    const first = slot.render(Static());
    const second = slot.render(Static());

    expect(factory).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it("isolates state and memoization across separate slots", () => {
    let nextId = 0;
    const Counter = component((props: { initial: number }) => {
      const instanceId = ++nextId;
      return html`<div>${instanceId}:${props.initial}</div>`;
    });

    const slotA = createSlot();
    const slotB = createSlot();

    const a1 = slotA.render(Counter({ initial: 0 }));
    const b1 = slotB.render(Counter({ initial: 0 }));

    expect(a1.values).toEqual([1, 0]);
    expect(b1.values).toEqual([2, 0]);
    expect(slotA.render(Counter({ initial: 0 }))).toBe(a1);
    expect(slotB.render(Counter({ initial: 0 }))).toBe(b1);
  });

  it("re-runs the factory when a non-function prop changes and skips when unchanged", () => {
    const factory = vi.fn((props: { count: number; label: string }) => html`<span>${props.label}:${props.count}</span>`);
    const Counter = component(factory);
    const slot = createSlot();

    const first = slot.render(Counter({ count: 1, label: "a" }));
    const second = slot.render(Counter({ count: 1, label: "a" }));
    const third = slot.render(Counter({ count: 2, label: "a" }));

    expect(factory).toHaveBeenCalledTimes(2);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
    expect(third.values).toEqual(["a", 2]);
  });

  it("uses Object.is semantics for non-function props (NaN stays memoized, +0 vs -0 updates)", () => {
    const factory = vi.fn((props: { value: number }) => html`<span>${props.value}</span>`);
    const Num = component(factory);
    const slot = createSlot();

    slot.render(Num({ value: Number.NaN }));
    slot.render(Num({ value: Number.NaN }));
    expect(factory).toHaveBeenCalledTimes(1);

    slot.render(Num({ value: +0 }));
    expect(factory).toHaveBeenCalledTimes(2);

    slot.render(Num({ value: -0 }));
    expect(factory).toHaveBeenCalledTimes(3);
  });

  it("re-runs when non-function prop keys are added or removed and cleans stale keys", () => {
    let latestObservedProps: Record<string, unknown> | undefined;
    const factory = vi.fn((props: { a: number; b?: string }) => {
      latestObservedProps = props;
      return html`<span>${props.a}:${props.b ?? "none"}</span>`;
    });
    const Box = component(factory);
    const slot = createSlot();

    slot.render(Box({ a: 1, b: "hello" }));
    expect("b" in latestObservedProps!).toBe(true);

    const updated = slot.render(Box({ a: 1 }));
    expect(factory).toHaveBeenCalledTimes(2);
    expect(updated.values).toEqual([1, "none"]);
    expect("b" in latestObservedProps!).toBe(false);
  });

  it("re-runs when params transition between undefined and an object (even with only callbacks)", () => {
    const factory = vi.fn((props?: { onClick?: () => string }) => (props ? html`<button @click=${props.onClick}>btn</button>` : html`<span>none</span>`));
    const Toggleable = component(factory);
    const slot = createSlot();

    const first = slot.render(Toggleable());
    expect(first.strings.join("")).toContain("none");

    const second = slot.render(Toggleable({ onClick: () => "clicked" }));
    expect(factory).toHaveBeenCalledTimes(2);
    expect((second.values[0] as () => string)()).toBe("clicked");

    const third = slot.render(Toggleable());
    expect(factory).toHaveBeenCalledTimes(3);
    expect(third.strings.join("")).toContain("none");
  });

  it("does not re-run when inline callback props change and always invokes the latest closure", () => {
    const factory = vi.fn((props: { id: string; onAction: (n: number) => string }) => {
      // Destructured and directly bound — both must stay fresh without re-running factory
      const { onAction } = props;
      return html`<button @click=${onAction}>${props.id}</button>`;
    });
    const ActionButton = component(factory);
    const slot = createSlot();

    let version = 1;
    const tpl1 = slot.render(ActionButton({ id: "save", onAction: (n) => `v${version}:${n}` }));
    const boundHandler = tpl1.values[0] as (n: number) => string;

    expect(boundHandler(10)).toBe("v1:10");

    version = 2;
    const tpl2 = slot.render(ActionButton({ id: "save", onAction: (n) => `latest-${version}:${n * 2}` }));

    expect(factory).toHaveBeenCalledTimes(1);
    expect(tpl2).toBe(tpl1);
    expect(boundHandler(10)).toBe("latest-2:20");
  });

  it("handles removed callback props safely without re-running or invoking stale handlers", () => {
    const stale = vi.fn(() => "stale");
    const factory = vi.fn((props: { onClick?: () => string }) => html`<button @click=${props.onClick}></button>`);
    const Btn = component(factory);
    const slot = createSlot();

    const tpl = slot.render(Btn({ onClick: stale }));
    const handler = tpl.values[0] as () => unknown;
    expect(handler()).toBe("stale");

    slot.render(Btn({}));
    expect(factory).toHaveBeenCalledTimes(1);
    expect(handler()).toBeUndefined();
    expect(stale).toHaveBeenCalledTimes(1);
  });

  it("re-runs when a callback prop changes from a function to undefined", () => {
    const factory = vi.fn((props: { onClick: (() => void) | undefined }) => html`<button ?disabled=${!props.onClick}></button>`);
    const Btn = component(factory);
    const slot = createSlot();

    const tpl1 = slot.render(Btn({ onClick: () => {} }));
    expect(tpl1.values[0]).toBe(false);

    const tpl2 = slot.render(Btn({ onClick: undefined }));
    expect(factory).toHaveBeenCalledTimes(2);
    expect(tpl2.values[0]).toBe(true);
  });

  it("binds method-style callbacks to the latest props object", () => {
    const Box = component((props: { label: string; describe: () => string }) => html`<button @click=${props.describe}></button>`);
    const slot = createSlot();

    const tpl = slot.render(
      Box({
        label: "hello",
        describe(this: { label: string }) {
          return this.label;
        },
      }),
    );
    const handler = tpl.values[0] as () => string;
    expect(handler()).toBe("hello");
  });

  it("switches cleanly when rendering a different component in the same slot even with identical props", () => {
    const factoryA = vi.fn((props: { id: number; onClick: () => string }) => html`<a @click=${props.onClick}>A:${props.id}</a>`);
    const factoryB = vi.fn((props: { id: number; onClick: () => string }) => html`<b @click=${props.onClick}>B:${props.id}</b>`);
    const CompA = component(factoryA);
    const CompB = component(factoryB);
    const slot = createSlot();

    const tplA = slot.render(CompA({ id: 1, onClick: () => "from-A" }));
    const handlerA = tplA.values[0] as () => string;
    expect(handlerA()).toBe("from-A");
    expect(tplA.strings.join("")).toContain("A:");

    const tplB = slot.render(CompB({ id: 1, onClick: () => "from-B" }));
    const handlerB = tplB.values[0] as () => string;
    expect(factoryA).toHaveBeenCalledTimes(1);
    expect(factoryB).toHaveBeenCalledTimes(1);
    expect(tplB.strings.join("")).toContain("B:");
    expect(handlerB()).toBe("from-B");
    // Old component's proxy is isolated from the new component's props
    expect(handlerA()).toBeUndefined();
  });

  it("switches cleanly between two no-props components in the same slot", () => {
    const CompA = component(() => html`<span>A</span>`);
    const CompB = component(() => html`<span>B</span>`);
    const slot = createSlot();

    expect(slot.render(CompA()).strings.join("")).toContain("A");
    expect(slot.render(CompB()).strings.join("")).toContain("B");
  });

  it("binds a fresh props proxy when swapping to a component that renders without params first and with params later", () => {
    const CompA = component((props: { label: string }) => html`<span>${props.label}</span>`);
    const CompB = component((props?: { label: string; onClick: () => string }) =>
      props ? html`<button @click=${props.onClick}>${props.label}</button>` : html`<span>empty</span>`,
    );
    const slot = createSlot();

    slot.render(CompA({ label: "A" }));
    expect(slot.render(CompB()).strings.join("")).toContain("empty");

    const tpl = slot.render(CompB({ label: "B", onClick: () => "ok" }));
    expect(tpl.values[1]).toBe("B");
    expect((tpl.values[0] as () => string)()).toBe("ok");
  });
});

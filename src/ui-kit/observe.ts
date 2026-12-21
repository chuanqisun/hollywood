import { noChange, type TemplateResult } from "lit-html";
import { AsyncDirective, directive } from "lit-html/async-directive.js";
import { Observable, type Unsubscribable } from "rxjs";

class ObserveDirective extends AsyncDirective {
  private observable: Observable<unknown> | undefined;
  private sub: Unsubscribable | undefined;
  private gen = 0;

  render(observable: Observable<unknown>) {
    if (this.observable !== observable) {
      this.cleanup();
      this.observable = observable;
      if (this.isConnected) {
        return this.subscribe(observable);
      }
    }
    return noChange;
  }

  private subscribe(observable: Observable<unknown>): unknown {
    const myGen = ++this.gen;
    let syncValue: unknown = noChange;
    let isSync = true;

    const sub = observable.subscribe((v: unknown) => {
      if (myGen !== this.gen) return;
      if (isSync) {
        syncValue = v;
        return;
      }
      if (this.isConnected) {
        this.setValue(v);
      }
    });

    isSync = false;
    if (myGen !== this.gen) {
      sub.unsubscribe();
      return noChange;
    }
    this.sub = sub;
    return syncValue;
  }

  private cleanup(): void {
    this.gen += 1;
    this.sub?.unsubscribe();
    this.sub = undefined;
  }

  disconnected(): void {
    this.cleanup();
  }

  reconnected(): void {
    if (this.observable) {
      const val = this.subscribe(this.observable);
      if (val !== noChange && this.isConnected) {
        this.setValue(val);
      }
    }
  }
}

export const observe = directive(ObserveDirective);

export function withEffect(template: TemplateResult, ...effects$: Observable<unknown>[]): TemplateResult {
  return observe(
    new Observable((subscriber) => {
      subscriber.next(template);
      for (const effect$ of effects$) {
        if (subscriber.closed) return;
        subscriber.add(effect$.subscribe({ error: (err) => subscriber.error(err) }));
      }
    }),
  ) as TemplateResult;
}

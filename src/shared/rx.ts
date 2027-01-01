import { distinctUntilChanged, map, type Observable } from "rxjs";

/**
 * Projects a slice of a reactive state stream and suppresses duplicate emissions.
 */
export function select<T, R>(source$: Observable<T>, project: (value: T) => R, equals?: (a: R, b: R) => boolean): Observable<R> {
  return equals ? source$.pipe(map(project), distinctUntilChanged(equals)) : source$.pipe(map(project), distinctUntilChanged());
}

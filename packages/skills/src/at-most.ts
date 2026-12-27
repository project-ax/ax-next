/** Run jobs, at most `most` at the same time. The others wait for their turn, in order. */
export function atMost(most: number): <T>(job: () => Promise<T>) => Promise<T> {
  let running = 0;
  const queue: Array<() => void> = [];
  return async (job) => {
    if (running === most) await new Promise<void>((resolve) => queue.push(resolve));
    else running += 1;
    try {
      return await job();
    } finally {
      const next = queue.shift();
      // Whoever is next takes this place, so `running` stays as it is.
      if (next === undefined) running -= 1;
      else next();
    }
  };
}

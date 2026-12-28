// Account for fire-and-forget work during shutdown.
const pending = new Set<Promise<unknown>>();
export function track<T>(task: Promise<T>) {
  pending.add(task);
  const done = () => {
    pending.delete(task);
  };
  task.then(done, done);
  return task;
}
export async function settle() {
  while (pending.size) await Promise.allSettled([...pending]);
}

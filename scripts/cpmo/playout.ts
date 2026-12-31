// Read-only tap at PcmPlayer's scheduling boundary. No PCM, audio nodes or timers.
// Account only for scheduled buffer intervals crossed by the existing AudioContext.
export function createPlayoutClock() {
  let generation = Date.now();
  let completed = 0;
  let lastTurn: number | undefined;
  let lastCut = false;
  const queue: { start: number; end: number; turn?: number }[] = [];
  function read(now: number) {
    while (queue.length && queue[0]!.end <= now) {
      const item = queue.shift()!;
      completed += item.end - item.start;
      lastTurn = item.turn;
    }
    const head = queue[0];
    const playing = !!head && head.start <= now;
    const playedMs = Math.round(1000 * (completed + (playing ? now - head!.start : 0)));
    return { generation, playedMs, playing, turn: head?.turn ?? lastTurn, cut: lastCut };
  }
  return {
    read,
    schedule(start: number, duration: number, turn?: number) {
      if (lastCut) {
        lastCut = false;
        completed = 0;
        generation++;
      }
      queue.push({ start, end: start + duration, turn });
    },
    clear(now: number) {
      const snapshot = read(now);
      lastTurn = snapshot.turn;
      completed = snapshot.playedMs / 1000;
      queue.length = 0;
      lastCut = true;
    },
  };
}

const hourMs = 60 * 60 * 1000;

export const uqbarScheduleAt = (now: Date) => {
  const at = (hours: number) => new Date(now.getTime() + hours * hourMs).toISOString();
  return [
    { availableFrom: at(18), availableUntil: at(20) },
    {},
    { availableFrom: at(-1), availableUntil: at(2) },
  ] as const;
};

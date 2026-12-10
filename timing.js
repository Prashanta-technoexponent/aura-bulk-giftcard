function stopwatch(label) {
  const t0 = Date.now();
  let last = t0;
  return {
    lap(stage) {
      const now = Date.now();
      console.log(`[timing] ${label} | ${stage}: ${now - last} ms (total ${now - t0} ms)`);
      last = now;
    }
  };
}
module.exports = { stopwatch };
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { OverwatchMonitor } from "../dist/esm/index.js";
import type { MatchSample, OverwatchEvent } from "../dist/esm/index.js";

/** Deterministic clock. */
class FakeClock {
  private current = 1_000_000;
  readonly now = (): number => this.current;
  advance(delta: number): this {
    this.current += delta;
    return this;
  }
}

const win = (performance: number, extra: Partial<MatchSample> = {}): MatchSample => ({
  outcome: "win",
  performance,
  ...extra,
});

const loss = (performance: number, extra: Partial<MatchSample> = {}): MatchSample => ({
  outcome: "loss",
  performance,
  ...extra,
});

/** Feed a sequence of samples, returning the final assessment. */
const feed = (
  monitor: OverwatchMonitor,
  playerId: string,
  samples: readonly MatchSample[],
): ReturnType<OverwatchMonitor["recordMatch"]> => {
  let last: ReturnType<OverwatchMonitor["recordMatch"]> = null;
  for (const sample of samples) last = monitor.recordMatch(playerId, sample);
  return last;
};

const build = (
  config: ConstructorParameters<typeof OverwatchMonitor>[0] = {},
): { monitor: OverwatchMonitor; clock: FakeClock; events: OverwatchEvent[] } => {
  const clock = new FakeClock();
  const events: OverwatchEvent[] = [];
  const monitor = new OverwatchMonitor({
    now: clock.now,
    ...config,
    sink: (event) => events.push(event),
  });
  return { monitor, clock, events };
};

/** Ten mediocre matches, varied enough to look human. */
const mediocre = [
  loss(38),
  loss(42),
  loss(40),
  loss(39),
  win(41),
  loss(37),
  loss(43),
  loss(40),
  win(39),
  loss(41),
];

/** Five elite matches in a row. */
const elite = [win(95), win(97), win(96), win(98), win(99)];

describe("OverwatchMonitor", () => {
  it("stays quiet for a consistently mediocre player", () => {
    const { monitor, events } = build();
    const assessment = feed(monitor, "p1", [
      ...mediocre,
      win(40),
      win(41),
      loss(39),
      win(42),
      win(40),
    ]);

    assert.ok(assessment !== null);
    assert.equal(assessment.verdict, "normal");
    assert.equal(assessment.signals.length, 0);
    assert.equal(events.filter((event) => event.type === "overwatch.signal").length, 0);
    assert.equal(assessment.latched, false);
  });

  it("signals a sudden jump from horrible to elite", () => {
    const { monitor, events } = build();
    const assessment = feed(monitor, "p1", [...mediocre, ...elite]);

    assert.ok(assessment !== null);
    assert.ok(assessment.risk >= 4.5);
    assert.ok(["review", "flag"].includes(assessment.verdict));
    assert.ok(assessment.signals.some((signal) => signal.code === "overwatch.skill_jump"));

    const signals = events.filter((event) => event.type === "overwatch.signal");
    assert.equal(signals.length, 1, "signal must fire exactly once");
    assert.equal(signals[0]?.advisory, true);
    assert.equal(signals[0]?.source, "server");
    assert.equal(signals[0]?.playerId, "p1");
    assert.ok((signals[0]?.signals.length ?? 0) >= 1);
  });

  it("detects a win streak without a performance jump", () => {
    const { monitor } = build();
    const baseline = [
      win(50),
      loss(52),
      win(49),
      loss(53),
      win(51),
      loss(50),
      win(48),
      loss(52),
      win(50),
      loss(51),
    ];
    feed(monitor, "streaker", baseline);
    feed(monitor, "streaker", [win(51), win(52), win(50), win(53), win(51)]);

    const assessment = monitor.assess("streaker");
    assert.ok(assessment !== null);
    const streak = assessment.signals.find((signal) => signal.code === "overwatch.win_streak");
    assert.ok(streak !== undefined, "expected a win streak signal");
    assert.equal(streak?.weight, 3);
    assert.equal(assessment.verdict, "watch");
  });

  it("does not signal a genuinely improving player", () => {
    const { monitor, events } = build();
    for (let i = 0; i < 40; i += 1) {
      const performance = 40 + i * 1.6; // smooth, slow climb
      monitor.recordMatch("improver", i % 3 === 0 ? win(performance) : loss(performance));
    }

    const assessment = monitor.assess("improver");
    assert.ok(assessment !== null);
    assert.equal(assessment.verdict, "normal");
    assert.equal(events.filter((event) => event.type === "overwatch.signal").length, 0);
  });

  it("does not signal a player who was always strong", () => {
    const { monitor, events } = build();
    const alwaysStrong = [
      win(96),
      win(94),
      loss(95),
      win(97),
      win(93),
      loss(96),
      win(95),
      win(98),
      win(94),
      win(96),
    ];
    feed(monitor, "veteran", alwaysStrong);
    feed(monitor, "veteran", [win(97), win(96), win(98), win(95), win(97)]);

    assert.equal(events.filter((event) => event.type === "overwatch.signal").length, 0);
  });

  it("refuses to judge before the baseline is large enough", () => {
    const { monitor, events } = build({ config: { minBaselineSamples: 8 } });
    const assessment = feed(monitor, "smurf", [win(100), win(100), win(100)]);

    assert.ok(assessment !== null);
    assert.equal(assessment.verdict, "normal");
    assert.equal(assessment.signals.length, 0);
    assert.equal(monitor.playerCount, 1);
    assert.equal(events.filter((event) => event.type === "overwatch.signal").length, 0);
  });

  it("detects an unbeaten history without signalling on its own", () => {
    const { monitor, events } = build();
    for (let i = 0; i < 15; i += 1) monitor.recordMatch("unbeaten", win(60));

    const assessment = monitor.assess("unbeaten");
    assert.ok(assessment !== null);
    assert.ok(assessment.signals.some((signal) => signal.code === "overwatch.unbeaten"));
    assert.equal(assessment.verdict, "watch");
    assert.equal(
      events.filter((event) => event.type === "overwatch.signal").length,
      0,
      "watch level must not fire a signal",
    );
  });

  it("detects an outlier metric jump", () => {
    const { monitor } = build({
      config: {
        metricThresholds: { accuracy: { min: 0.9, baselineMax: 0.5, weight: 3 } },
      },
    });

    for (let i = 0; i < 10; i += 1) {
      monitor.recordMatch(
        "aimer",
        loss(50, { metrics: { accuracy: 0.25 + (i % 3) * 0.02 } }),
      );
    }
    for (let i = 0; i < 5; i += 1) {
      monitor.recordMatch("aimer", win(52, { metrics: { accuracy: 0.96 } }));
    }

    const assessment = monitor.assess("aimer");
    assert.ok(assessment !== null);
    const metric = assessment.signals.find(
      (signal) => signal.code === "overwatch.peak_metric",
    );
    assert.ok(metric !== undefined);
    assert.equal(metric?.detail["metric"], "accuracy");
    assert.equal(metric?.weight, 3);
  });

  it("flags unnaturally consistent elevated play", () => {
    const { monitor } = build({ config: { signalAt: "flag" } });
    for (let i = 0; i < 10; i += 1) monitor.recordMatch("robot", loss(50 + (i % 5)));
    for (let i = 0; i < 5; i += 1) monitor.recordMatch("robot", win(80));

    const assessment = monitor.assess("robot");
    assert.ok(assessment !== null);
    assert.ok(
      assessment.signals.some((signal) => signal.code === "overwatch.too_consistent"),
    );
  });

  it("decays risk when the anomaly stops", () => {
    const { monitor } = build({ config: { signalAt: "flag", emitOnce: false } });
    feed(monitor, "p1", [...mediocre, ...elite]);
    const hot = monitor.assess("p1");
    assert.ok(hot !== null);
    assert.ok(hot.risk > 0);

    for (let i = 0; i < 25; i += 1) {
      monitor.recordMatch("p1", loss(40 + (i % 4)));
    }

    const cold = monitor.assess("p1");
    assert.ok(cold !== null);
    assert.ok(cold.risk < hot.risk, "risk should decay");
    assert.equal(cold.verdict, "normal");
  });

  it("latches after signalling and resumes only after acknowledge()", () => {
    const { monitor, events } = build();
    feed(monitor, "p1", [...mediocre, ...elite]);

    const latched = monitor.assess("p1");
    assert.equal(latched?.latched, true);

    for (let i = 0; i < 5; i += 1) monitor.recordMatch("p1", win(99));
    assert.equal(
      events.filter((event) => event.type === "overwatch.signal").length,
      1,
      "no repeated signals while latched",
    );

    assert.equal(monitor.acknowledge("p1"), true);
    assert.equal(monitor.acknowledge("p1"), false, "second acknowledge is a no-op");
    assert.equal(events.some((event) => event.type === "overwatch.acknowledged"), true);

    monitor.recordMatch("p1", win(99));
    assert.equal(
      events.filter((event) => event.type === "overwatch.signal").length,
      2,
      "monitoring resumes after acknowledgement",
    );
  });

  it("can repeat signals when emitOnce is disabled", () => {
    const { monitor, events } = build({
      config: { emitOnce: false, latchMs: 0 },
    });
    feed(monitor, "p1", [...mediocre, ...elite]);
    for (let i = 0; i < 3; i += 1) monitor.recordMatch("p1", win(99));
    assert.ok(
      events.filter((event) => event.type === "overwatch.signal").length >= 2,
    );
  });

  it("resets a player completely", () => {
    const { monitor, events } = build();
    feed(monitor, "p1", [...mediocre, ...elite]);
    assert.equal(monitor.playerCount, 1);
    assert.equal(monitor.reset("p1"), true);
    assert.equal(monitor.reset("p1"), false);
    assert.equal(monitor.playerCount, 0);
    assert.equal(monitor.assess("p1"), null);
    assert.equal(monitor.history("p1").length, 0);
    assert.equal(events.some((event) => event.type === "overwatch.reset"), true);
  });

  it("ignores invalid performance values", () => {
    const { monitor } = build();
    assert.equal(monitor.recordMatch("p1", { performance: Number.NaN }), null);
    assert.equal(monitor.recordMatch("p1", { performance: Number.POSITIVE_INFINITY }), null);
    assert.equal(monitor.playerCount, 0);
  });

  it("clamps invalid configuration and exposes it frozen", () => {
    const { monitor } = build({
      config: { recentWindow: -5, historySize: 1, thresholds: { watch: -1, review: -1, flag: -1 } },
    });
    assert.ok(monitor.configView.recentWindow >= 2);
    assert.ok(monitor.configView.historySize >= 8);
    assert.ok(monitor.configView.thresholds.watch >= 0);
    assert.equal(Object.isFrozen(monitor.configView), true);
  });

  it("bounds retained history to historySize", () => {
    const { monitor } = build({ config: { historySize: 8 } });
    for (let i = 0; i < 30; i += 1) monitor.recordMatch("p1", loss(40 + (i % 3)));
    assert.equal(monitor.history("p1").length, 8);
  });

  it("survives throwing sinks and keeps delivering to others", () => {
    const { monitor } = build({
      sink: () => {
        throw new Error("sink exploded");
      },
    });
    const received: string[] = [];
    monitor.on((event) => received.push(event.type));

    assert.doesNotThrow(() => feed(monitor, "p1", [...mediocre, ...elite]));
    assert.ok(received.includes("overwatch.signal"));
  });

  it("disposes cleanly and refuses further work", () => {
    const { monitor } = build();
    monitor.dispose();
    monitor.dispose();
    assert.equal(monitor.isDisposed, true);
    assert.equal(monitor.recordMatch("p1", win(90)), null);
    assert.throws(() => monitor.attach({ recordSignal: () => null }), /disposed/);
  });
});

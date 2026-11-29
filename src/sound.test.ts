import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { params } from "./params";
import {
  Sound,
  levelGain,
  SOUNDS,
  bounceLoudness,
  isMuted,
  playThroughSilentSwitch,
  wakeOnGesture,
  type AudioContextLike,
  type AudioNodeLike,
  type BufferSourceLike,
  type GainNodeLike,
  type SoundName,
} from "./sound";

const defaults = { ...params };

// The audio puts itself to sleep when nothing has happened for a while, so time is the tests' to move.
beforeEach(() => vi.useFakeTimers());

afterEach(() => {
  Object.assign(params, defaults);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const NAMES = Object.keys(SOUNDS) as SoundName[];
/** How long each file is, as a browser's decoder reports it. */
// (A record of any name, so that it already knows the bag's zip and the notebook's paper, QWW-109, before they are sounds of their own.)
const LENGTH: Record<string, number> = { cheerFx: 1.67, hit: 4.032, bounce: 0.888, rising: 0.189, out: 0.708, applause: 5.828, zipper: 0.768, paper: 0.384 };
const CHEER_FILE = "./tennis/sounds/successful-event.wav";
const CHEER_LENGTH = 3.0;
const CHEER_FX_FILE = "./tennis/sounds/success-fx.wav";
const nameOf = (file: string) => (file === CHEER_FILE ? ("cheer" as SoundName) : file === CHEER_FX_FILE ? ("cheerFx" as SoundName) : NAMES.find((name) => SOUNDS[name].file === file)!);
/** Let everything that is waiting on a promise run. */
const settle = () => vi.advanceTimersByTimeAsync(0);

interface Decoded {
  duration: number;
  name: SoundName;
}

interface FakeGain extends GainNodeLike {
  /** When its volume was told to fade out, if it was. */
  fadedAt?: number;
  /** What it was connected to. */
  to?: AudioNodeLike;
}

/** A filter or limiter, which remembers what it was connected to. */
interface FakeNode extends AudioNodeLike {
  kind: string;
  to?: AudioNodeLike;
}

/** A sound the page asked the audio to start. */
interface Started {
  name: SoundName;
  at: number;
  offset: number;
  duration: number;
  volume: number;
  gain: FakeGain;
  /** When it was told to stop, if it was cut short. */
  stoppedAt?: number;
}

/**
 * A stand-in for the browser's audio that writes down what it is asked to do. A file's "bytes" are its own
 * address, which is how a fake decoder knows which sound it is looking at.
 */
function fakeAudio(
  options: {
    failLoad?: SoundName;
    noAudio?: boolean;
    startAsleep?: boolean;
    /** The context only reports a change of state a moment after it is asked, as a real one does. */
    slowState?: boolean;
    /** Waking the context never finishes, as when a phone call has taken the audio. */
    stuckAsleep?: boolean;
    /** Making a sound throws, as on a context that has been closed. */
    breakNodes?: boolean;
  } = {},
) {
  const state = { now: 0, muted: false, gain: 1, contexts: 0, resumes: 0, suspends: 0, contextState: "running" };
  const loads: string[] = [];
  const started: Started[] = [];
  const limiters: Array<FakeNode & { threshold: { value: number }; ratio: { value: number } }> = [];
  const destination: FakeNode = { kind: "destination", connect: () => undefined };

  const context: AudioContextLike = {
    get currentTime() {
      return state.now;
    },
    get state() {
      return state.contextState;
    },
    destination,
    resume: async () => {
      state.resumes++;
      if (options.stuckAsleep) return new Promise<void>(() => undefined);
      if (options.slowState) await Promise.resolve();
      state.contextState = "running";
    },
    suspend: async () => {
      state.suspends++;
      if (options.slowState) await Promise.resolve();
      state.contextState = "suspended";
    },
    createGain: () => {
      const gain: FakeGain = {
        gain: {
          value: 1,
          setTargetAtTime: (_target, at) => {
            gain.fadedAt = at;
          },
        },
        connect(to: AudioNodeLike) {
          gain.to = to;
        },
      };
      return gain;
    },
    createDynamicsCompressor: () => {
      const limiter = {
        kind: "limiter",
        threshold: { value: -24 },
        knee: { value: 30 },
        ratio: { value: 12 },
        attack: { value: 0.003 },
        release: { value: 0.25 },
        connect(to: AudioNodeLike) {
          limiter.to = to;
        },
      } as FakeNode & { threshold: { value: number }; knee: { value: number }; ratio: { value: number }; attack: { value: number }; release: { value: number } };
      limiters.push(limiter);
      return limiter;
    },
    createBufferSource: () => {
      if (options.breakNodes) throw new Error("Cannot create a node on a closed context");
      let entry: Started | undefined;
      let into: FakeGain | undefined;
      const source: BufferSourceLike & { buffer: Decoded | null } = {
        buffer: null,
        connect(to: AudioNodeLike) {
          into = to as FakeGain;
        },
        start(at, offset, duration) {
          entry = { name: source.buffer!.name, at, offset, duration, volume: into!.gain.value, gain: into! };
          started.push(entry);
        },
        stop(at) {
          entry!.stoppedAt = at;
        },
      };
      return source;
    },
  };

  const env = {
    createContext: () => {
      if (options.noAudio) throw new Error("no Web Audio here");
      state.contexts++;
      state.contextState = options.startAsleep ? "suspended" : "running";
      return context;
    },
    load: async (url: string) => {
      loads.push(url);
      if (options.failLoad && SOUNDS[options.failLoad].file === url) throw new Error("not found");
      return new TextEncoder().encode(url).buffer as ArrayBuffer;
    },
    decode: async (data: ArrayBuffer) => {
      const name = nameOf(new TextDecoder().decode(data));
      return { duration: (name as string) === "cheer" ? CHEER_LENGTH : LENGTH[name], name } satisfies Decoded;
    },
    muted: () => state.muted,
    gain: () => state.gain,
  };

  /** The sounds that are still playing at the moment: not cut short, not finished. */
  const playing = () => started.filter((s) => s.stoppedAt === undefined && s.at + s.duration > state.now);
  return { env, state, loads, started, playing, limiters, destination };
}

/** A sound whose visitor has already done something, with the files ready to play. */
async function awake(options?: Parameters<typeof fakeAudio>[0]) {
  const audio = fakeAudio(options);
  const sound = new Sound(audio.env);
  await settle();
  sound.interact();
  return { ...audio, sound };
}

describe("bounceLoudness", () => {
  it("is silent for a gentle contact, which is what keeps a resting or settling ball quiet", () => {
    expect(bounceLoudness(0)).toBe(0);
    expect(bounceLoudness(0.05)).toBe(0); // what a ball at rest jitters at
    expect(bounceLoudness(params.soundBounceMinSpeed - 0.01)).toBe(0);
    expect(bounceLoudness(params.soundBounceMinSpeed)).toBeGreaterThan(0);
  });

  it("gets louder the harder the impact, in step with its speed, up to the full-volume speed and no further", () => {
    const speeds = [0.5, 1, 2, 3, 4, 5];
    const loudness = speeds.map(bounceLoudness);
    loudness.slice(1).forEach((value, i) => expect(value).toBeGreaterThan(loudness[i]));
    expect(bounceLoudness(params.soundBounceFullSpeed / 2)).toBeCloseTo(0.5);
    expect(bounceLoudness(params.soundBounceFullSpeed)).toBe(1);
    expect(bounceLoudness(params.soundBounceFullSpeed * 3)).toBe(1);
  });

  it("follows the numbers in params, so that the sliders work", () => {
    params.soundBounceMinSpeed = 1.5;
    expect(bounceLoudness(1.4)).toBe(0);
    expect(bounceLoudness(1.5)).toBeGreaterThan(0);
    params.soundBounceFullSpeed = 2;
    expect(bounceLoudness(2)).toBe(1);
  });
});

describe("levelGain", () => {
  it("is nothing at off, and the quiet level at on", () => {
    expect(levelGain("off")).toBe(0);
    expect(levelGain("on")).toBeGreaterThan(0);
    expect(levelGain("on")).toBeLessThan(1);
  });

  it("follows the number in params, so that the slider works", () => {
    params.soundGain = 0.2;
    expect(levelGain("on")).toBe(0.2);
  });
});

describe("isMuted", () => {
  it("is on until the visitor says off: nothing stored yet counts as on, and so does the old on", () => {
    expect(isMuted(() => null)).toBe(false);
    expect(isMuted(() => "on")).toBe(false);
    expect(isMuted(() => "soft")).toBe(false); // an old level counts as on
    expect(isMuted(() => "off")).toBe(true);
  });

  it("is on when the browser will not say what is stored", () => {
    expect(
      isMuted(() => {
        throw new Error("storage is blocked");
      }),
    ).toBe(false);
  });
});

describe("Sound", () => {
  it("has its files fetched and decoded and its audio made by the time it is first needed, but plays nothing until the visitor has done something", async () => {
    // The audio is made at once, so that the slow part is over before the visitor first presses anything.
    const audio = fakeAudio();
    const sound = new Sound(audio.env);
    expect(audio.loads).toEqual(NAMES.map((name) => SOUNDS[name].file));
    expect(audio.state.contexts).toBe(1);
    await settle(); // everything is ready to play, so only the visitor's say-so is missing
    sound.play("hit");
    sound.bounce(5);
    sound.play("rising");
    sound.play("out");
    expect(audio.started).toEqual([]);
    expect(audio.state.resumes).toBe(0); // and not even woken
  });

  it("plays once the visitor has done something, with the audio it made at the start", async () => {
    const audio = fakeAudio();
    const sound = new Sound(audio.env);
    await settle();
    sound.interact();
    sound.interact();
    expect(audio.state.contexts).toBe(1); // a gesture wakes the audio, and does not make more
    sound.play("hit");
    expect(audio.started.map((s) => s.name)).toEqual(["hit"]);
  });

  it("leaves the audio asleep until the visitor does something, and wakes it then", async () => {
    const audio = fakeAudio({ startAsleep: true });
    const sound = new Sound(audio.env);
    await settle();
    expect(audio.state.resumes).toBe(0);
    sound.interact();
    expect(audio.state.resumes).toBe(1);
    expect(audio.state.contextState).toBe("running");
  });

  it("puts audio that a browser started running straight to sleep, since there is nothing to hear yet", async () => {
    const audio = fakeAudio(); // starts running, as where a browser lets pages play at once
    new Sound(audio.env);
    await settle();
    expect(audio.state.suspends).toBe(1);
    expect(audio.state.contextState).toBe("suspended");
  });

  it("wakes the audio for a sound, and puts it back to sleep once nothing has happened for a few seconds", async () => {
    const { sound, state } = await awake();
    expect(state.contextState).toBe("running"); // the gesture woke it
    vi.advanceTimersByTime(2999);
    expect(state.contextState).toBe("running");
    vi.advanceTimersByTime(1);
    expect(state.contextState).toBe("suspended");
    const resumes = state.resumes;
    sound.play("hit"); // a sound wakes it again, with no gesture needed this time
    expect(state.contextState).toBe("running");
    expect(state.resumes).toBe(resumes + 1);
  });

  it("leaves the audio asleep for a visitor who has sound off, and wakes it for the first gesture after they switch it on", () => {
    const audio = fakeAudio({ startAsleep: true });
    const sound = new Sound(audio.env);
    audio.state.muted = true;
    sound.interact();
    sound.interact();
    expect(audio.state.resumes).toBe(0);
    audio.state.muted = false;
    sound.interact();
    expect(audio.state.resumes).toBe(1);
  });

  it("wakes the audio for a sound asked for just after it was put to sleep, before the context has said so", async () => {
    const { sound, state } = await awake({ slowState: true });
    await settle();
    expect(state.contextState).toBe("running");
    vi.advanceTimersByTime(3000); // the audio is told to sleep, and the context still says "running" for a moment
    expect(state.contextState).toBe("running");
    const resumes = state.resumes;
    sound.play("hit");
    expect(state.resumes).toBe(resumes + 1); // so it has to be asked, not trusted, to be awake
  });

  it("starts only a couple of sounds while the audio is waking up, so that they cannot pile up behind a wake-up that stalls", async () => {
    const { sound, started, state } = await awake({ stuckAsleep: true });
    for (let i = 0; i < 6; i++) sound.play("bounce");
    expect(state.contextState).toBe("suspended"); // it never did wake
    expect(started).toHaveLength(2);
  });

  it("never lets a failure in the audio out of a sound: it is switched off with a warning, and the toy carries on", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { sound, started } = await awake({ breakNodes: true });
    expect(() => sound.play("hit")).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(() => sound.play("hit")).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1); // it does not keep trying, or keep complaining
    expect(started).toEqual([]);
  });

  it("keeps the audio awake for as long as sounds and gestures keep coming", async () => {
    const { sound, state } = await awake();
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(2000); // each is a long time after the last, but not as long as the audio waits...
      sound.play("bounce");
    }
    expect(state.contextState).toBe("running");
    vi.advanceTimersByTime(2000);
    sound.interact(); // ...and so is a gesture
    vi.advanceTimersByTime(2000);
    expect(state.contextState).toBe("running");
    vi.advanceTimersByTime(1000);
    expect(state.contextState).toBe("suspended");
    expect(state.suspends).toBe(2); // once when it was made, once now: never in between
  });

  it.each(NAMES)("plays the %s sound from its own file, skipping the silence the encoder left in front of it", async (name) => {
    const { sound, started } = await awake();
    sound.play(name);
    const { from, to } = SOUNDS[name];
    expect(started).toHaveLength(1);
    expect(started[0].name).toBe(name);
    expect(started[0].offset).toBe(from);
    expect(started[0].offset + started[0].duration).toBeCloseTo(Math.min(to ?? Infinity, LENGTH[name]));
  });

  it("starts the hit and the bounce after the 1105 samples of silence the encoder left, and stops the hit before its silent tail", () => {
    expect(SOUNDS.hit.from).toBeCloseTo(0.023, 3);
    expect(SOUNDS.bounce.from).toBeCloseTo(0.046, 3);
    expect(SOUNDS.rising.from).toBe(0);
    expect(SOUNDS.out.from).toBe(0);
    expect(SOUNDS.hit.to).toBeLessThan(1); // the file is 4 s long
  });

  it("plays each sound at the volume in params, scaled by how loud it was asked for, as the sliders change it", async () => {
    const { sound, started } = await awake();
    sound.play("hit");
    sound.play("hit", 0.5);
    params.soundHit = 0.2;
    sound.play("hit");
    sound.play("rising");
    sound.play("out");
    expect(started.map((s) => s.volume)).toEqual([
      defaults.soundHit,
      defaults.soundHit / 2,
      0.2,
      defaults.soundRising,
      defaults.soundOut,
    ]);
  });

  it("plays everything at the quiet level when on, never past the loudest a file can be", async () => {
    const { sound, started, state } = await awake();
    state.gain = levelGain("on");
    sound.play("hit");
    expect(started[started.length - 1].volume).toBeCloseTo(defaults.soundHit * defaults.soundGain);
    params.soundOut = 20;
    params.soundGain = 1;
    state.gain = levelGain("on");
    sound.play("out");
    expect(started[started.length - 1].volume).toBe(1);
  });

  it("plays nothing at off", async () => {
    const { sound, started, state } = await awake();
    state.muted = true;
    state.gain = levelGain("off");
    sound.play("hit");
    sound.bounce(5);
    expect(started).toEqual([]);
  });

  it("sends every sound through the limiter and then the speaker, with no tone filter in between", async () => {
    const { sound, started, limiters, destination } = await awake();
    sound.play("hit");
    expect(limiters).toHaveLength(1);
    expect(started[0].gain.to).toBe(limiters[0]);
    expect(limiters[0].to).toBe(destination);
    expect(limiters[0].threshold.value).toBeLessThan(0);
    expect(limiters[0].ratio.value).toBeGreaterThan(4); // a limiter, not a gentle compressor
  });

  it("plays the tuned volumes at the quiet level, made 1.5 times louder on 2026-11-26 (QWW-108)", () => {
    expect(defaults).toMatchObject({ soundHit: 0.25, soundBounce: 0.125, soundRising: 0.18, soundOut: 0.5, soundMaxVoices: 4, soundGain: 0.15 });
    expect(levelGain("on")).toBe(0.15);
  });

  // QWW-126. Loudest 400 ms of each file (EBU R128 momentary, ffmpeg `ebur128`; short files padded with 1 s of silence), measured on e815be7.
  const LOUDEST_LUFS = { hit: -19.6, rising: -26.6, applause: -9.0 }; // applause: its first 3.2 s
  const RISING_BEFORE = 0.25; // soundRising before QWW-126
  const played = (lufs: number, volume: number) => lufs + 20 * Math.log10(volume);

  it("plays the applause at 0.1, about 2.5 dB over the hit, by its loudest 400 ms (QWW-131)", () => {
    expect(defaults.soundApplause).toBe(0.1);
    const over = played(LOUDEST_LUFS.applause, defaults.soundApplause) - played(LOUDEST_LUFS.hit, defaults.soundHit);
    expect(over).toBeGreaterThanOrEqual(2);
    expect(over).toBeLessThanOrEqual(3);
  });

  // QWW-131. Loudest 400 ms of the cheer's two files (same measure as above): successful-event.wav -27.8 LUFS, success-fx.wav -7.0 LUFS.
  it("plays the cheer's second layer at 0.2, no more than 8 dB over the first, by their loudest 400 ms (QWW-131)", () => {
    expect(defaults.cheerFxVolume).toBe(0.2);
    expect(defaults.cheerVolume).toBe(0.95);
    const over = played(-7.0, defaults.cheerFxVolume) - played(-27.8, defaults.cheerVolume);
    expect(over).toBeLessThanOrEqual(8);
  });

  it("plays the rising pop 2.5 to 3.5 dB under where it was (QWW-126)", () => {
    const drop = played(LOUDEST_LUFS.rising, RISING_BEFORE) - played(LOUDEST_LUFS.rising, defaults.soundRising);
    expect(drop).toBeGreaterThanOrEqual(2.5);
    expect(drop).toBeLessThanOrEqual(3.5);
  });

  it("plays the bag's zip at 0.07 and the notebook's paper at 0.25, each about as loud to the ear as a full-speed bounce (QWW-109)", () => {
    expect(defaults).toMatchObject({ soundZipper: 0.07, soundPaper: 0.25 });
  });

  it("credits the bag's zip and the notebook's paper in CITATIONS.md and in the credits on the page, like the other sounds (QWW-109)", () => {
    const files = import.meta.glob(["../CITATIONS.md", "../index.html"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    for (const [file, text] of Object.entries(files)) {
      expect(text, file).toMatch(/bag zip[^\n]*Kodack/);
      expect(text, file).toContain("https://freesound.org/people/Kodack/sounds/256404/");
      expect(text, file).toMatch(/notebook[^\n]*yatoimtop/);
      expect(text, file).toContain("https://freesound.org/people/yatoimtop/sounds/346835/");
    }
    expect(Object.keys(files)).toHaveLength(2);
  });

  it("plays no bounce for a soft contact, and some for a hard one", async () => {
    const { sound, started } = await awake();
    sound.bounce(params.soundBounceMinSpeed - 0.01);
    sound.bounce(0.05);
    expect(started).toEqual([]);
    sound.bounce(params.soundBounceMinSpeed);
    expect(started.map((s) => s.name)).toEqual(["bounce"]);
  });

  it("plays a bounce louder the harder the impact, and no louder than the bounce volume", async () => {
    const { sound, started } = await awake();
    for (const speed of [1, 2, 3, 4.5]) sound.bounce(speed);
    sound.bounce(params.soundBounceFullSpeed);
    sound.bounce(params.soundBounceFullSpeed * 10);
    const volumes = started.map((s) => s.volume);
    expect(volumes).toHaveLength(6);
    volumes.slice(1, 5).forEach((volume, i) => expect(volume).toBeGreaterThan(volumes[i]));
    expect(volumes[4]).toBeCloseTo(params.soundBounce);
    expect(volumes[5]).toBeCloseTo(params.soundBounce);
  });

  it("never has more sounds playing at once than soundMaxVoices; the oldest give way, with a quick fade", async () => {
    params.soundMaxVoices = 4;
    const { sound, started, playing, state } = await awake();
    const names: SoundName[] = ["bounce", "bounce", "out", "rising", "bounce", "bounce", "rising", "bounce", "out", "bounce"];
    names.forEach((name, i) => {
      state.now = i * 0.001; // all within a hundredth of a second, so none has finished
      sound.play(name);
      expect(playing().length).toBeLessThanOrEqual(4);
    });
    expect(started).toHaveLength(10);
    // The last four asked for are the four still playing.
    expect(playing()).toEqual(started.slice(-4));
    // Each of the others was faded out and then stopped, not cut off dead.
    for (const cut of started.slice(0, 6)) {
      expect(cut.gain.fadedAt).toBeDefined();
      expect(cut.stoppedAt).toBeGreaterThan(cut.gain.fadedAt!);
    }
  });

  it("never cuts a hit short and never counts it among the sounds playing at once", async () => {
    params.soundMaxVoices = 2;
    const { sound, started, playing, state } = await awake();
    sound.play("hit");
    for (let i = 0; i < 6; i++) {
      state.now = 0.001 * (i + 1);
      sound.play(i % 2 ? "out" : "bounce");
    }
    state.now = 0.01;
    sound.play("hit");
    const hits = started.filter((s) => s.name === "hit");
    expect(hits).toHaveLength(2);
    for (const hit of hits) {
      expect(hit.gain.fadedAt).toBeUndefined();
      expect(hit.stoppedAt).toBeUndefined();
    }
    // Both hits play next to the two other sounds that fit; the others gave way.
    expect(playing().filter((s) => s.name !== "hit")).toHaveLength(2);
    expect(playing().filter((s) => s.name === "hit")).toHaveLength(2);
  });

  // QWW-108: the sounds that answer one deliberate action (the hit, the point's applause, the cheer, a can's pop on a pour) are never
  // cut short and never count toward soundMaxVoices. Only the patter shares the cap: bounces, the pop of a ball rising out of an "i", and
  // the "out" whoosh.
  it("cuts nothing to start the applause, the cheer or a pour's pop next to four bounces, and later bounces never cut them (QWW-108)", async () => {
    params.soundMaxVoices = 4;
    const { sound, started, playing, state } = await awake();
    sound.preload("cheer");
    await settle();
    for (let i = 0; i < 4; i++) {
      state.now = i * 0.001;
      sound.play("bounce");
    }
    state.now = 0.01;
    sound.play("applause");
    sound.play("cheer");
    sound.play("rising", 1, true); // a can's pop on a pour: kept, unlike the pop of a ball rising out of an "i"
    sound.play("hit");
    expect(started.filter((s) => s.stoppedAt !== undefined), "nothing was cut to make room for them").toEqual([]);
    expect(playing()).toHaveLength(8);
    // more patter: each new bounce cuts the oldest bounce, never one of the kept sounds
    for (let i = 0; i < 6; i++) {
      state.now = 0.02 + i * 0.001;
      sound.play(i % 3 === 2 ? "out" : "bounce");
    }
    const kept = started.filter((s) => s.name === "applause" || (s.name as string) === "cheer" || s.name === "hit" || (s.name === "rising" && s.at === 0.01));
    expect(kept.map((s) => s.name as string).sort()).toEqual(["applause", "cheer", "hit", "rising"]);
    for (const k of kept) {
      expect(k.stoppedAt, `${k.name} is never cut`).toBeUndefined();
      expect(k.gain.fadedAt === undefined || k.name === "applause", `${k.name} is never faded early`).toBe(true);
    }
    const patter = playing().filter((s) => !kept.includes(s));
    expect(patter, "the patter still shares four places").toHaveLength(4);
    expect(patter).toEqual(started.slice(-4));
  });

  it("still lets a fifth bounce cut the oldest bounce, and the pop of a ball rising out of an \"i\" stays part of the patter (QWW-108)", async () => {
    params.soundMaxVoices = 4;
    const { sound, started, playing, state } = await awake();
    sound.play("rising"); // a ball rising out of an "i": patter
    for (let i = 0; i < 4; i++) {
      state.now = 0.001 * (i + 1);
      sound.play("bounce");
    }
    expect(started[0].stoppedAt, "the rising pop gave way").toBeDefined();
    expect(playing()).toEqual(started.slice(1));
  });

  it("fetches the cheer's second layer with the cheer, and plays it at its own volume, never cut short (QWW-117)", async () => {
    params.soundMaxVoices = 1;
    const { sound, started } = await awake();
    sound.preload("cheer");
    await settle();
    sound.play("bounce");
    sound.play("cheerFx" as SoundName);
    sound.play("bounce");
    const fx = started.find((s) => (s.name as string) === "cheerFx")!;
    expect(fx, "it played").toBeDefined();
    expect(fx.volume).toBeCloseTo(0.2 * 1, 1); // 0.2 times the sound level in force
    expect(fx.stoppedAt, "never cut").toBeUndefined();
  });

  it("stays awake until the applause and the cheer have finished, then sleeps (QWW-108)", async () => {
    const { sound, state } = await awake();
    sound.preload("cheer");
    await settle();
    const step = async (ms: number) => {
      state.now += ms / 1000;
      await vi.advanceTimersByTimeAsync(ms);
    };
    for (const [name, length] of [["applause", 3.2], ["cheer", CHEER_LENGTH]] as const) {
      sound.play(name);
      const end = state.now + length;
      while (state.now < end - 0.15) {
        await step(100);
        expect(state.contextState, `still awake ${(state.now - end).toFixed(1)} s from the end of the ${name}`).toBe("running");
      }
      await step(4000);
      expect(state.contextState, `asleep once the ${name} has finished and the toy is left alone`).toBe("suspended");
    }
  });

  it("lets a hit through while the audio is still waking, when other sounds are held back", async () => {
    const { sound, started } = await awake({ startAsleep: true, stuckAsleep: true });
    sound.interact();
    sound.play("bounce");
    sound.play("bounce");
    sound.play("bounce"); // held back: only two may queue while waking
    sound.play("hit");
    expect(started.map((s) => s.name)).toEqual(["bounce", "bounce", "hit"]);
  });

  it("lets sounds that have finished make room by themselves, cutting nothing", async () => {
    params.soundMaxVoices = 2;
    const { sound, started, state } = await awake();
    sound.play("bounce");
    sound.play("bounce");
    state.now = 5; // both are long over
    sound.play("bounce");
    sound.play("bounce");
    expect(started).toHaveLength(4);
    expect(started.filter((s) => s.stoppedAt !== undefined)).toEqual([]);
  });

  it("is silent while sound is off, for every sound, and speaks again the moment it is on", async () => {
    const { sound, started, state } = await awake();
    state.muted = true;
    for (const name of NAMES) sound.play(name);
    sound.bounce(params.soundBounceFullSpeed);
    expect(started).toEqual([]);
    state.muted = false;
    for (const name of NAMES) sound.play(name);
    expect(started.map((s) => s.name)).toEqual(NAMES);
  });

  it("is silent for a sound whose file has not been turned into sound yet, and plays it as soon as it has", async () => {
    const audio = fakeAudio();
    const sound = new Sound(audio.env);
    sound.interact();
    sound.play("hit"); // too soon: the decoding is still going on
    expect(audio.started).toEqual([]);
    await settle();
    sound.play("hit");
    expect(audio.started).toHaveLength(1);
  });

  it("wakes the audio again on a later gesture if it has gone back to sleep, and otherwise leaves it alone", async () => {
    const audio = fakeAudio({ startAsleep: true });
    const sound = new Sound(audio.env);
    sound.interact();
    sound.interact();
    sound.interact();
    expect(audio.state.resumes).toBe(1); // awake after the first, and left alone
    audio.state.contextState = "suspended"; // as when the browser puts a page's audio to sleep
    sound.interact();
    expect(audio.state.resumes).toBe(2);
  });

  it("plays what it can when one file fails to load, and says so", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { sound, started } = await awake({ failLoad: "bounce" });
    for (const name of NAMES) sound.play(name);
    expect(started.map((s) => s.name)).toEqual(NAMES.filter((name) => name !== "bounce")); // every sound but the one that failed (since QWW-109, the zipper and the paper too)
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("stays quiet, without a fuss, where there is no Web Audio", async () => {
    const audio = fakeAudio({ noAudio: true });
    const sound = new Sound(audio.env);
    expect(() => sound.interact()).not.toThrow();
    await settle();
    sound.play("hit");
    expect(audio.started).toEqual([]);
  });
});

describe("wakeOnGesture", () => {
  it.each(["pointerup", "touchend", "click", "keydown"])("wakes the audio on a %s", async (type) => {
    const audio = fakeAudio({ startAsleep: true });
    const target = new EventTarget();
    wakeOnGesture(new Sound(audio.env), target);
    expect(audio.state.resumes).toBe(0);
    target.dispatchEvent(new Event(type));
    expect(audio.state.resumes).toBe(1);
  });

  it("does not wake it for anything that is not a gesture, such as the pointer drifting over the page", () => {
    const audio = fakeAudio({ startAsleep: true });
    const target = new EventTarget();
    wakeOnGesture(new Sound(audio.env), target);
    for (const type of ["pointermove", "mousemove", "scroll", "resize"]) target.dispatchEvent(new Event(type));
    expect(audio.state.resumes).toBe(0);
  });

  it("does not wake it for a press, only for letting go: a press is still being judged a tap or a hold, and on a phone it is not a gesture", () => {
    const audio = fakeAudio({ startAsleep: true });
    const target = new EventTarget();
    wakeOnGesture(new Sound(audio.env), target);
    target.dispatchEvent(new Event("pointerdown"));
    target.dispatchEvent(new Event("touchstart"));
    expect(audio.state.resumes).toBe(0);
    target.dispatchEvent(new Event("pointerup"));
    expect(audio.state.resumes).toBe(1);
  });
});

describe("playThroughSilentSwitch", () => {
  it("asks Safari to treat the page's audio as playback, which the iPhone's silent switch does not mute", () => {
    const nav = { audioSession: { type: "auto" } };
    playThroughSilentSwitch(nav);
    expect(nav.audioSession.type).toBe("playback");
  });

  it("does nothing in a browser without an audio session, or one that refuses", () => {
    expect(() => playThroughSilentSwitch({})).not.toThrow();
    const strict = {
      audioSession: {
        set type(_: string) {
          throw new Error("no");
        },
        get type() {
          return "auto";
        },
      },
    };
    expect(() => playThroughSilentSwitch(strict)).not.toThrow();
  });
});

import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import ConflictBadge from "../components/warroom/ConflictBadge";
import ConsensusStream from "../components/warroom/ConsensusStream";
import type { Conflict } from "../hooks/useAgentStatuses";
import { message } from "./helpers";

const text = () => document.body.textContent!;

describe("the conflict card", () => {
  const conflict = (extra: Partial<Conflict> = {}): Conflict => ({
    agent: "budget",
    round: 1,
    msgId: 1,
    resolved: false,
    ...extra,
  });

  test("closes a few seconds after the conflict is settled", async () => {
    const wait = globalThis.setTimeout;
    vi.stubGlobal("setTimeout", (f: () => void, ms = 0) => wait(f, ms === 4000 ? 100 : ms));
    const { rerender } = render(<ConflictBadge conflicts={[conflict()]} />);
    expect(text()).toContain("BUDGET CONFLICT");
    rerender(<ConflictBadge conflicts={[conflict({ resolved: true })]} />);
    expect(text()).toContain("CONSENSUS REACHED");
    await waitFor(() => expect(text()).not.toContain("CONSENSUS REACHED"));
  });

  test("names what the conflict is about", () => {
    render(<ConflictBadge conflicts={[conflict({ agent: "logistics" })]} />);
    expect(text()).toContain("SCHEDULE CONFLICT");
    expect(text()).not.toContain("BUDGET CONFLICT");
  });
});

describe("the chat for a screen reader", () => {
  let frames: FrameRequestCallback[];
  const runFrames = (n: number) =>
    act(() => {
      for (let i = 0; i < n; i++) frames.splice(0).forEach((f) => f(0));
    });
  beforeEach(() => {
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
  });

  test("gets a message when it is complete, not letter by letter", () => {
    const messages = [{ ...message(1, { agent: "budget", role: "objection", content: "Too expensive" }), live: true }];
    render(<ConsensusStream messages={messages} phase="streaming" />);
    const log = screen.getByRole("log");
    runFrames(2);
    expect(log.textContent).toBe("");
    runFrames(20);
    expect(log.textContent).toBe("Budget: Too expensive");
  });

  test("hears how it ended, and the typed copy is not read a second time", () => {
    render(<ConsensusStream messages={[message(1, { content: "start" })]} phase="done" />);
    expect(screen.getByRole("log").textContent).toBe("System: startMISSION COMPLETE");
    expect(screen.getAllByText("start")[0].closest("[aria-hidden=true]")).toBeTruthy();
  });
});

import { useEffect, useRef, type ReactNode } from "react";
import type { Cut } from "../../hooks/useTalk";
import { useT } from "../../i18n";
import { fill } from "../../lib/lodging";
import { money } from "../../lib/money";
import type { Phase } from "../../streamState";
import type { AgentMsg, Trip } from "../../types";
import Glass from "../Glass";
import Icon, { isAgent } from "../Icon";
import PanelHead from "./PanelHead";

interface Props {
  trip: Trip;
  messages: AgentMsg[];
  cuts: Map<number, Cut[]>;
  phase: Phase;
  narrow: boolean;
  /** The buttons below the chat. */
  children?: ReactNode;
}

// "… exceeds the 500.00 EUR budget by 87.00 EUR. Please replace A, B" -> the first sentence: the list
// below it says the rest better
const firstSentence = (text: string) => text.match(/^[\s\S]*?[.!?](?=\s+\p{Lu})/u)?.[0] ?? text;

function Message({ msg, cuts, currency }: { msg: AgentMsg; cuts?: Cut[]; currency: string }) {
  const t = useT();
  if (!isAgent(msg.agent)) {
    return (
      <li className="msg sys">
        <p>{msg.content}</p>
      </li>
    );
  }
  const priced = cuts?.filter((c) => c.target != null && c.cost != null) ?? [];
  const text = priced.length > 0 ? firstSentence(msg.content) : msg.content;
  return (
    <li className={`msg ${msg.role === "objection" ? "no" : ""}`}>
      <span className="who">
        <Icon name={msg.agent} />
      </span>
      <div>
        <h3>
          {t.agents[msg.agent]} {msg.role !== "info" && <span>{t.says[msg.role]}</span>}
        </h3>
        {text.split(/\n{2,}/).map((part, n) => (
          <p key={n}>{part}</p>
        ))}
        {priced.length > 0 && (
          <ul className="cuts" aria-label={t.pleaseReplace}>
            {priced.map((c, n) => (
              <li key={n}>
                {c.name}
                <span>
                  <s>{money(c.cost!)}</s> <small>{currency}</small>
                </span>
                <em>{fill(t.atMost, { n: money(c.target!) })}</em>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

/** What the agents say, newest at the bottom. */
export default function TalkPanel({ trip, messages, cuts, phase, narrow, children }: Props) {
  const t = useT();
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const lastTopRef = useRef(0);

  // The chat follows its last line until the user scrolls up. Only a move up counts: when the text
  // grows before the scroll event arrives, the view is far from the end without anyone scrolling.
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (atEnd || el.scrollTop < lastTopRef.current) stickRef.current = atEnd;
    lastTopRef.current = el.scrollTop;
  };

  // New messages, the buttons below and the size of the window all change what fits
  useEffect(() => {
    const el = scrollRef.current!;
    const observer = new ResizeObserver(() => {
      if (stickRef.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    return () => observer.disconnect();
  }, []);

  return (
    <Glass as="section" read plain={narrow} className="feed" aria-label={t.talk} data-avoid="">
      {!narrow && <PanelHead trip={trip} />}
      <div className="scroll" ref={scrollRef} onScroll={onScroll} tabIndex={0}>
        <div>
          <ol role="log" aria-label={t.talk}>
            {messages.map((m) => (
              <Message key={m.id} msg={m} cuts={cuts.get(m.id)} currency={trip.currency} />
            ))}
          </ol>
          {phase === "streaming" && (
            <p className="thinking soft">
              <span className="dots" aria-hidden="true"><i /><i /><i /></span> {t.thinking}
            </p>
          )}
          {messages.length === 0 && phase !== "streaming" && <p className="soft none">{t.chatEmpty}</p>}
        </div>
      </div>
      {children && <div className="bar">{children}</div>}
    </Glass>
  );
}

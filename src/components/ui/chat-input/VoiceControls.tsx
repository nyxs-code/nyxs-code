import React from "react";
import { useTranslations } from "@/lib/i18n";
import { useCloseOnBlur } from "@/lib/useCloseOnBlur";
import { deviceOptions } from "@/lib/audioDevices";
import { Icons } from "./icons";
import type { VoiceInput } from "./useVoiceInput";

/** The mic: hold or click to dictate, right-click to pick the microphone. The only one in Nyxs: every
 *  box that takes dictation shows it (with `useDictation`). `menu` is the side its list opens
 *  towards: "end" at the right of a box, "start" when it is at the left of a small one. */
export const MicButton: React.FC<{ voice: VoiceInput; menu?: "start" | "end" }> = ({ voice, menu = "end" }) => {
    const t = useTranslations().chatInput;
    const { voiceState, micMenuOpen, setMicMenuOpen, mics, micId, chooseMic, onMicPointerDown, onMicPointerUp, onMicClick, openMicMenu } = voice;
    useCloseOnBlur(micMenuOpen, () => setMicMenuOpen(false));
    return (
        <div className="group/mic relative flex items-center mb-0.5">
            {micMenuOpen && (
                <>
                    <div className="fixed inset-0 z-40" onClick={() => setMicMenuOpen(false)} onContextMenu={(e) => { e.preventDefault(); setMicMenuOpen(false); }} />
                    <div data-mod-menu data-webview-hole className={`absolute bottom-full ${menu === "start" ? "left-0" : "right-0"} mb-2 z-50 w-80 bg-bg-200 border border-bg-300 rounded-[8px] shadow-2xl p-1.5`} role="menu" aria-label={t.voiceSelectMic}>
                        <div className="px-2 pt-1 pb-1.5 text-[11px] font-medium text-text-400">{t.voiceSelectMic}</div>
                        {deviceOptions(mics, t.voiceDefaultMic, t.voiceMicFallback).map((m) => (
                            <button
                                key={m.id}
                                type="button"
                                role="menuitemradio"
                                aria-checked={micId === m.id}
                                onClick={() => chooseMic(m.id)}
                                className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-[13px] text-left text-text-100 hover:bg-bg-300 transition-colors"
                            >
                                <span className="truncate">{m.label}</span>
                                {micId === m.id && <Icons.Check className="w-4 h-4 shrink-0 text-accent" />}
                            </button>
                        ))}
                    </div>
                </>
            )}
            {!micMenuOpen && voiceState !== "transcribing" && (
                <span className="app-tooltip pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover/mic:block w-max max-w-[13.5rem] whitespace-normal px-2.5 py-1.5 text-left shadow-xl z-50">
                    {voiceState === "recording" ? (
                        <span className="block text-[12px] font-semibold">{t.voiceRecordingHint}</span>
                    ) : (
                        <>
                            <span className="block text-[12px] font-semibold">{t.voiceHoldToRecord}</span>
                            <span className="block text-[11px] leading-snug app-tooltip-muted mt-0.5">{t.voiceRightClickSettings}</span>
                        </>
                    )}
                </span>
            )}
            <button
                onPointerDown={onMicPointerDown}
                onPointerUp={onMicPointerUp}
                onPointerCancel={onMicPointerUp}
                onClick={onMicClick}
                onContextMenu={(e) => void openMicMenu(e)}
                disabled={voiceState === "transcribing"}
                className={`inline-flex items-center justify-center shrink-0 transition-all h-7 w-7 rounded-[7px] active:scale-95 select-none touch-none ${
                    voiceState === "recording"
                        ? "text-accent bg-accent/15 hover:bg-accent/20"
                        : voiceState === "transcribing"
                          ? "text-accent"
                          : "text-text-400 hover:text-text-200 hover:bg-bg-200"
                }`}
                type="button"
                aria-label={voiceState === "recording" ? t.voiceRecordingHint : t.voiceHoldToRecord}
                aria-haspopup="menu"
                aria-expanded={micMenuOpen}
                aria-pressed={voiceState === "recording"}
            >
                {voiceState === "transcribing" ? (
                    <Icons.Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                    <Icons.Mic className="w-4 h-4" />
                )}
            </button>
        </div>
    );
};

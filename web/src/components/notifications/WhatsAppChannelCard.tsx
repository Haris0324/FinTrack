"use client";

import { useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Lock,
  MessageSquare,
  Phone,
  Send,
  ShieldCheck,
  Loader2,
  AlertCircle,
} from "lucide-react";
import toast from "react-hot-toast";

export interface WhatsAppChannelCardProps {
  phone: string;
  phoneVerified: boolean;
  whatsappOptIn: boolean;
  channelEnabled: boolean;
  channelName: string;
  channelUrl: string | null;
  isEnabledInPrefs: boolean;
  onToggleChannelPref?: (nextVal: boolean) => void;
  onVerified?: (newPhone: string) => void;
  onSubscribed?: () => void;
}

export default function WhatsAppChannelCard({
  phone,
  phoneVerified,
  whatsappOptIn,
  channelEnabled,
  channelName,
  channelUrl,
  isEnabledInPrefs,
  onToggleChannelPref,
  onVerified,
  onSubscribed,
}: WhatsAppChannelCardProps) {
  const [phoneInput, setPhoneInput] = useState(phone || "");
  const [verifying, setVerifying] = useState(false);
  const [subscribing, setSubscribing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [previewMessage, setPreviewMessage] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState("");
  const [changingNumber, setChangingNumber] = useState(false);

  const handleVerifyPhone = async () => {
    setInlineError(null);
    setVerifying(true);
    try {
      const res = await fetch("/api/notifications/whatsapp/verify-phone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          codeSentTo ? { phone: codeSentTo, code: codeInput } : { phone: phoneInput }
        ),
      });
      const data = await res.json();
      if (!res.ok) {
        setInlineError(data.error || "Invalid phone number");
        toast.error(data.error || "Invalid phone number");
        return;
      }
      if (data.step === "code_sent") {
        setCodeSentTo(data.phone);
        setCodeInput("");
        toast.success(data.message || "Verification code sent on WhatsApp");
        return;
      }
      setPhoneInput(data.phone);
      setCodeSentTo(null);
      setCodeInput("");
      setChangingNumber(false);
      toast.success(data.message || "WhatsApp phone verified!");
      onVerified?.(data.phone);
    } catch {
      setInlineError("Network error while verifying phone number.");
      toast.error("Failed to verify phone number");
    } finally {
      setVerifying(false);
    }
  };

  const handleResendCode = async () => {
    if (!codeSentTo) return;
    setVerifying(true);
    setInlineError(null);
    try {
      const res = await fetch("/api/notifications/whatsapp/verify-phone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: codeSentTo }),
      });
      const data = await res.json();
      if (!res.ok) {
        setInlineError(data.error || "Could not resend code");
        toast.error(data.error || "Could not resend code");
        return;
      }
      setCodeInput("");
      toast.success(data.message || "New code sent on WhatsApp");
    } catch {
      toast.error("Could not resend code");
    } finally {
      setVerifying(false);
    }
  };

  const handleFollowChannel = async () => {
    setInlineError(null);
    setSubscribing(true);
    try {
      const res = await fetch("/api/notifications/whatsapp/subscribe", {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        setInlineError(data.error || "Unable to open WhatsApp channel");
        toast.error(data.error || "Unable to open WhatsApp channel");
        return;
      }
      toast.success(data.message || `Opening ${channelName}`);
      onSubscribed?.();
      const targetUrl = data.channelUrl || channelUrl;
      if (targetUrl) {
        const win = window.open(targetUrl, "_blank", "noopener,noreferrer");
        if (!win) window.location.href = targetUrl; // popup blocked
      }
    } catch {
      toast.error("Could not process WhatsApp channel redirect");
    } finally {
      setSubscribing(false);
    }
  };

  const handleTestBroadcast = async () => {
    setTesting(true);
    setInlineError(null);
    try {
      const res = await fetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send_test", channel: "whatsapp" }),
      });
      const data = await res.json();
      if (data.previewMessage) setPreviewMessage(data.previewMessage);
      if (!res.ok) {
        const msg = data.message || data.error || "Test failed";
        setInlineError(msg);
        toast.error(msg);
        return;
      }
      toast.success(data.message || "WhatsApp broadcast preview ready");
    } catch {
      toast.error("Failed to generate WhatsApp broadcast");
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="p-4 rounded-xl border border-card-border bg-background/60 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
              phoneVerified
                ? "bg-emerald-500/15 text-emerald-500 border border-emerald-500/30"
                : "bg-amber-500/15 text-amber-500 border border-amber-500/30"
            }`}
          >
            {phoneVerified ? (
              <MessageSquare className="w-4 h-4" />
            ) : (
              <Lock className="w-4 h-4" />
            )}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-sm font-bold text-foreground">
                WhatsApp Official Channel
              </h4>
              {phoneVerified ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-500 border border-emerald-500/30">
                  <CheckCircle2 className="w-3 h-3" />
                  Unlocked ({phone})
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-500 border border-amber-500/30">
                  <Lock className="w-3 h-3" />
                  Phone Required
                </span>
              )}
            </div>
            <p className="text-[11px] text-muted mt-0.5">
              {phoneVerified
                ? `Receive autonomous BTC news & XGBoost predictions via "${channelName}" (admin-only broadcast channel).`
                : "Add and verify a legitimate WhatsApp mobile number on your account to unlock access to our official WhatsApp prediction channel."}
            </p>
          </div>
        </div>

        {onToggleChannelPref && (
          <button
            type="button"
            disabled={!phoneVerified || !channelEnabled}
            onClick={() => onToggleChannelPref(!isEnabledInPrefs)}
            className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${
              !phoneVerified || !channelEnabled
                ? "bg-card-border/60 opacity-50 cursor-not-allowed"
                : isEnabledInPrefs
                ? "bg-emerald-500 cursor-pointer"
                : "bg-card-border cursor-pointer"
            }`}
            title={
              !phoneVerified
                ? "Verify your phone number first to enable WhatsApp notifications"
                : "Toggle WhatsApp channel preference"
            }
          >
            <div
              className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-all shadow ${
                phoneVerified && isEnabledInPrefs ? "right-1" : "left-1"
              }`}
            />
          </button>
        )}
      </div>

      {!phoneVerified || changingNumber ? (
        <div className="p-3.5 rounded-lg bg-card border border-amber-500/25 space-y-3">
          <div className="flex items-start gap-2 text-xs text-muted">
            <ShieldCheck className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
            <span>
              Enter your active WhatsApp phone number with country code (e.g.{" "}
              <strong className="text-foreground">+92 300 1234567</strong> or{" "}
              <strong className="text-foreground">+1 415 555 0199</strong>) to
              verify WhatsApp eligibility and unlock the channel.
            </span>
          </div>
          {!codeSentTo ? (
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <Phone className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="tel"
                  value={phoneInput}
                  onChange={(e) => {
                    setPhoneInput(e.target.value);
                    setInlineError(null);
                  }}
                  placeholder="+92 300 1234567"
                  className="w-full bg-background border border-card-border rounded-lg pl-9 pr-3 py-2 text-xs text-foreground focus:outline-none focus:border-primary"
                />
              </div>
              <button
                type="button"
                disabled={verifying || !phoneInput.trim()}
                onClick={handleVerifyPhone}
                className="px-4 py-2 rounded-lg bg-primary text-white text-xs font-bold hover:bg-primary-hover transition-colors disabled:opacity-50 cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                {verifying ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Checking...
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Verify & Unlock
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-[11px] text-muted">
                Enter the 6-digit code we sent to <strong className="text-foreground">{codeSentTo}</strong> on WhatsApp.
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={codeInput}
                  onChange={(e) => {
                    setCodeInput(e.target.value.replace(/\D/g, "").slice(0, 6));
                    setInlineError(null);
                  }}
                  placeholder="123456"
                  className="flex-1 bg-background border border-card-border rounded-lg px-3 py-2 text-sm tracking-[0.4em] font-mono text-foreground focus:outline-none focus:border-primary"
                />
                <button
                  type="button"
                  disabled={verifying || codeInput.length !== 6}
                  onClick={handleVerifyPhone}
                  className="px-4 py-2 rounded-lg bg-primary text-white text-xs font-bold hover:bg-primary-hover transition-colors disabled:opacity-50 cursor-pointer inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  {verifying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                  Confirm code
                </button>
              </div>
              <div className="flex gap-3 text-[11px]">
                <button
                  type="button"
                  className="text-primary hover:underline"
                  onClick={() => {
                    setCodeSentTo(null);
                    setCodeInput("");
                  }}
                >
                  Change number
                </button>
                <button
                  type="button"
                  disabled={verifying}
                  className="text-primary hover:underline disabled:opacity-50"
                  onClick={() => void handleResendCode()}
                >
                  Resend code
                </button>
              </div>
            </div>
          )}
          {inlineError && (
            <p className="text-[11px] text-danger flex items-center gap-1.5 font-medium">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{inlineError}</span>
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={subscribing || !channelEnabled || !channelUrl}
              onClick={handleFollowChannel}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors shadow-sm cursor-pointer disabled:opacity-50"
            >
              {subscribing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ExternalLink className="w-3.5 h-3.5" />
              )}
              <span>
                {whatsappOptIn
                  ? "Open FinTrack WhatsApp Channel"
                  : "Follow Official WhatsApp Channel"}
              </span>
            </button>

            <button
              type="button"
              disabled={testing}
              onClick={handleTestBroadcast}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-card border border-card-border hover:bg-card-border/60 text-foreground text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
            >
              {testing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5 text-emerald-500" />
              )}
              <span>Preview / Test Signal</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setChangingNumber(true);
                setPhoneInput(phone || "");
              }}
              className="text-[11px] text-muted hover:text-foreground underline"
            >
              Change number
            </button>

            {!channelEnabled && (
              <span className="text-[11px] text-amber-500 font-medium">
                Channel paused by administrator
              </span>
            )}
            {channelEnabled && !channelUrl && (
              <span className="text-[11px] text-amber-500 font-medium">
                Channel link not published by the administrator yet
              </span>
            )}
          </div>

          {previewMessage && (
            <div className="p-3 rounded-lg bg-emerald-500/5 border border-emerald-500/25 text-[11px] text-foreground whitespace-pre-line font-mono leading-relaxed">
              {previewMessage}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

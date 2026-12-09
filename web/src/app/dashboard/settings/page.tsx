"use client";

import { useState, useEffect, useRef } from "react";
import DashboardLayout from "@/components/layout/DashboardLayout";
import { User, Lock, Bell, Activity, Camera, LogOut, ShieldAlert, Monitor, Smartphone, AlertTriangle, Loader2, Palette, Sun, Moon, Check, CheckCircle2 } from "lucide-react";
import PasswordStrengthIndicator from "@/components/auth/PasswordStrengthIndicator";
import WhatsAppChannelCard from "@/components/notifications/WhatsAppChannelCard";
import {
  ALL_MONITORED_TOPICS,
  BatchingMode,
  DEFAULT_NOTIFICATION_PREFERENCES,
  NotificationPreferences,
} from "@/lib/notifications";
import { requestAndSyncWebPushPermission, disableWebPushOnThisDevice } from "@/lib/web-push-client";
import { signOut, useSession } from "next-auth/react";
import toast from "react-hot-toast";
import { motion } from "framer-motion";
import { useTheme } from "@/components/providers/ThemeProvider";
import AppLoader from "@/components/ui/AppLoader";

export default function SettingsPage() {
  const { data: session, update: updateSession } = useSession();
  const { theme, setTheme, toggleTheme } = useTheme();
  const [activeTab, setActiveTab] = useState("profile");
  const [loading, setLoading] = useState(true);

  // Profile State
  const [profile, setProfile] = useState<any>({});
  const [savingProfile, setSavingProfile] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Security State
  const [passwords, setPasswords] = useState({ current: '', new: '', confirm: '' });
  const [isPasswordStrong, setIsPasswordStrong] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(false);

  // Modal States
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [show2FAModal, setShow2FAModal] = useState(false);
  const [showForgotPwdModal, setShowForgotPwdModal] = useState(false);
  const [twoFactorSetupCode, setTwoFactorSetupCode] = useState("");
  const [verifying2FA, setVerifying2FA] = useState(false);
  const [forgotPwdState, setForgotPwdState] = useState({ code: '', newPassword: '', loading: false });

  // Logs & Sessions State
  const [activities, setActivities] = useState<any[]>([]);
  const [sessions, setSessions] = useState<any[]>([]);
  const [activitiesLimit, setActivitiesLimit] = useState(5);
  const [loadingActivities, setLoadingActivities] = useState(false);

  // Notification Preferences & WhatsApp Channel State (Module 6)
  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferences>(DEFAULT_NOTIFICATION_PREFERENCES);
  const [savingNotifs, setSavingNotifs] = useState(false);
  const [waChannelInfo, setWaChannelInfo] = useState({
    enabled: true,
    name: "FinTrack Official BTC Signals",
    url: "",
  });

  useEffect(() => {
    fetchProfileData();
    fetchNotificationPrefs();
  }, []);

  // Every switch / chip in the Notifications tab is saved to the profile immediately.
  // If the server refuses the change, the previous value is restored.
  const [notifSaveState, setNotifSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const notifSaveSeq = useRef(0);
  const persistNotifPrefs = async (next: NotificationPreferences, prev: NotificationPreferences, label: string) => {
    const seq = ++notifSaveSeq.current;
    setNotifPrefs(next);
    setNotifSaveState("saving");
    try {
      const res = await fetch('/api/notifications/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferences: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to save');
      if (seq === notifSaveSeq.current) {
        setNotifPrefs(data.preferences);
        setNotifSaveState("saved");
      }
      toast.success(`${label} saved`, { id: 'notif-autosave' });
    } catch (err) {
      if (seq === notifSaveSeq.current) {
        setNotifPrefs(prev);
        setNotifSaveState("error");
      }
      toast.error(err instanceof Error && err.message !== 'Failed to save' ? err.message : `Could not save ${label.toLowerCase()}`, { id: 'notif-autosave' });
    }
  };
  const updateNotifPrefs = (fn: (p: NotificationPreferences) => NotificationPreferences, label: string) => {
    void persistNotifPrefs(fn(notifPrefs), notifPrefs, label);
  };

  const fetchNotificationPrefs = async () => {
    try {
      const res = await fetch('/api/notifications/preferences', { cache: 'no-store' });
      const data = await res.json();
      if (data.success) {
        setNotifPrefs(data.preferences);
        if (data.whatsappChannel) setWaChannelInfo(data.whatsappChannel);
      }
    } catch {}
  };

  useEffect(() => {
    if (activeTab === 'activity' || activeTab === 'security') {
      fetchLogsData();
    }
  }, [activeTab, activitiesLimit]);

  const fetchProfileData = async () => {
    try {
      const res = await fetch('/api/profile/me');
      const data = await res.json();
      if (data.success) {
        setProfile(data.user);
        setTwoFactorEnabled(data.user.twoFactorEnabled || false);
      }
    } catch (e) {
      toast.error('Failed to load profile');
    } finally {
      setLoading(false);
    }
  };

  const fetchLogsData = async () => {
    setLoadingActivities(true);
    try {
      const res = await fetch(`/api/activity?limit=${activitiesLimit}`);
      const data = await res.json();
      if (data.success) {
        setActivities(data.activities);

        const uniqueSessions: any[] = [];
        const seen = new Set();
        for (const sess of (data.sessions || [])) {
          const key = `${sess.ip}-${sess.device}-${sess.browser}`;
          if (!seen.has(key)) {
            seen.add(key);
            uniqueSessions.push(sess);
          }
        }
        setSessions(uniqueSessions);
      }
    } catch (e) {
      toast.error('Failed to load activity logs');
    } finally {
      setLoadingActivities(false);
    }
  };

  const handleProfileSave = async () => {
    setSavingProfile(true);
    try {
      const res = await fetch('/api/profile/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: profile.name,
          phone: profile.phone,
          company: profile.company,
          position: profile.position,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        if (data.user) {
          setProfile((prev: any) => ({ ...prev, ...data.user }));
        }
        toast.success('Profile updated successfully');
        await fetchNotificationPrefs();
        await updateSession(); // Refresh name/image in header/sidebar
      } else {
        toast.error(data.error || 'Failed to update profile');
      }
    } catch (e) {
      toast.error('An error occurred');
    } finally {
      setSavingProfile(false);
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 2 * 1024 * 1024) {
      toast.error('File size must be less than 2MB');
      return;
    }

    const reader = new FileReader();
    reader.onloadend = async () => {
      const base64String = reader.result as string;
      setProfile({ ...profile, profilePicture: base64String });

      try {
        const res = await fetch('/api/profile/update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profilePicture: base64String }),
        });
        if (res.ok) {
          const data = await res.json();
          setProfile({ ...profile, profilePicture: data.user.profilePicture });
          toast.success('Profile photo updated');
          await updateSession(); // Will trigger JWT refresh from DB
        } else {
          const errData = await res.json();
          console.error("Upload failed:", errData.error);
          toast.error(errData.error || 'Failed to update photo');
          fetchProfileData(); // Reset to server state
        }
      } catch (e) {
        toast.error('Failed to upload photo');
        fetchProfileData();
      }
    };
    reader.readAsDataURL(file);
  };

  const handlePhotoRemove = async () => {
    try {
      const res = await fetch('/api/profile/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profilePicture: '' }),
      });
      if (res.ok) {
        setProfile({ ...profile, profilePicture: '' });
        toast.success('Profile photo removed');
        await updateSession();
      } else {
        toast.error('Failed to remove photo');
      }
    } catch (e) {
      toast.error('Failed to remove photo');
    }
  };

  const handleDeleteAccount = async () => {
    try {
      const res = await fetch('/api/profile/delete', { method: 'DELETE' });
      if (res.ok) {
        toast.success('Account deleted successfully');
        signOut({ callbackUrl: '/signin' });
      } else {
        toast.error('Failed to delete account');
      }
    } catch (e) {
      toast.error('An error occurred');
    }
  };

  const handlePasswordUpdate = async () => {
    if (!isPasswordStrong) {
      toast.error('Please choose a stronger password');
      return;
    }
    if (passwords.new !== passwords.confirm) {
      toast.error('New passwords do not match');
      return;
    }
    setSavingPassword(true);
    try {
      const res = await fetch('/api/profile/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: passwords.current,
          newPassword: passwords.new,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        toast.success(data.message);
        setPasswords({ current: '', new: '', confirm: '' });
      } else {
        toast.error(data.error || 'Failed to update password');
      }
    } catch (e) {
      toast.error('An error occurred');
    } finally {
      setSavingPassword(false);
    }
  };

  const toggle2FA = async () => {
    if (twoFactorEnabled) {
      // Disabling 2FA
      try {
        const res = await fetch('/api/2fa/toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enable: false }),
        });
        const data = await res.json();
        if (res.ok) {
          setTwoFactorEnabled(false);
          toast.success(data.message);
        } else {
          toast.error(data.error || 'Failed to toggle 2FA');
        }
      } catch (e) {
        toast.error('An error occurred');
      }
    } else {
      // Enabling 2FA - Start Setup Flow
      try {
        const res = await fetch('/api/2fa/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: profile.email, purpose: 'setup' }),
        });
        if (res.ok) {
          setShow2FAModal(true);
        } else {
          toast.error('Failed to send verification code');
        }
      } catch (e) {
        toast.error('An error occurred');
      }
    }
  };

  const handleVerify2FASetup = async () => {
    if (!twoFactorSetupCode || twoFactorSetupCode.length < 6) return;
    setVerifying2FA(true);
    try {
      const res = await fetch('/api/2fa/verify-setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: twoFactorSetupCode }),
      });
      const data = await res.json();
      if (res.ok) {
        toast.success(data.message);
        setTwoFactorEnabled(true);
        setShow2FAModal(false);
        setTwoFactorSetupCode("");
      } else {
        toast.error(data.error || 'Invalid code');
      }
    } catch (e) {
      toast.error('An error occurred');
    } finally {
      setVerifying2FA(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    try {
      const res = await fetch('/api/sessions/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      });
      if (res.ok) {
        toast.success('Session revoked successfully');
        // Remove the session from state immediately
        setSessions(prev => prev.filter(s => s._id !== sessionId));
      } else {
        toast.error('Failed to revoke session');
      }
    } catch (e) {
      toast.error('An error occurred');
    }
  };

  const handleForgotPassword = async () => {
    try {
      const res = await fetch('/api/2fa/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: profile.email, purpose: 'setup' }), // Using setup to bypass 2FA check
      });
      if (res.ok) {
        setShowForgotPwdModal(true);
        toast.success('Password reset code sent to your email');
      } else {
        toast.error('Failed to send reset code');
      }
    } catch (e) {
      toast.error('An error occurred');
    }
  };

  const handleResetPassword = async () => {
    if (forgotPwdState.newPassword.length < 6) {
      toast.error('New password must be at least 6 characters');
      return;
    }
    setForgotPwdState({ ...forgotPwdState, loading: true });
    try {
      const res = await fetch('/api/profile/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: forgotPwdState.code, newPassword: forgotPwdState.newPassword }),
      });
      const data = await res.json();
      if (res.ok) {
        toast.success(data.message);
        setShowForgotPwdModal(false);
        setForgotPwdState({ code: '', newPassword: '', loading: false });
      } else {
        toast.error(data.error || 'Failed to reset password');
        setForgotPwdState({ ...forgotPwdState, loading: false });
      }
    } catch (e) {
      toast.error('An error occurred');
      setForgotPwdState({ ...forgotPwdState, loading: false });
    }
  };

  const renderThemeSettings = () => (
    <div className="p-6 rounded-xl bg-card border border-card-border shadow-sm animate-in fade-in duration-300">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 pb-6 border-b border-card-border">
        <div>
          <h3 className="text-lg font-bold text-foreground mb-1 flex items-center gap-2">
            <Palette className="w-5 h-5 text-primary" />
            Appearance & Theme
          </h3>
          <p className="text-sm text-muted">Customize how Fintrack looks on your device. Choose between Light and Dark mode.</p>
        </div>

        {/* Quick Theme Toggle Button */}
        <button
          onClick={() => {
            toggleTheme();
            toast.success(`Switched to ${theme === "dark" ? "Light" : "Dark"} Mode`);
          }}
          className="flex items-center gap-2.5 px-4 py-2 rounded-xl bg-background border border-card-border hover:border-primary text-foreground text-xs font-semibold shadow-sm transition-all shrink-0 hover:bg-card-border/20 cursor-pointer"
        >
          {theme === "dark" ? (
            <>
              <Sun className="w-4 h-4 text-amber-500" />
              <span>Switch to Light Mode</span>
            </>
          ) : (
            <>
              <Moon className="w-4 h-4 text-indigo-600" />
              <span>Switch to Dark Mode</span>
            </>
          )}
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
        {/* Light Theme Card */}
        <div 
          onClick={() => {
            if (theme !== "light") {
              setTheme("light");
              toast.success("Switched to Light Mode");
            }
          }}
          className={`p-5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between gap-4 ${
            theme === "light" 
              ? "bg-primary/5 border-primary ring-2 ring-primary/30 shadow-md" 
              : "bg-background border-card-border hover:border-card-border/80 hover:bg-card-border/10"
          }`}
        >
          <div>
            <div className="flex items-center justify-between mb-3">
              <div className="w-10 h-10 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center">
                <Sun className="w-5 h-5 text-amber-500" />
              </div>
              {theme === "light" ? (
                <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-primary text-white shadow-sm">
                  <Check className="w-3.5 h-3.5" /> Active
                </span>
              ) : (
                <span className="text-xs font-medium text-muted">Click to select</span>
              )}
            </div>
            <h4 className="text-base font-bold text-foreground mb-1">Light Mode</h4>
            <p className="text-xs text-muted leading-relaxed">
              Clean white workspace with high-contrast slate text and optimized line graphs for bright daylight environments.
            </p>
          </div>

          {/* Mini Preview Graphic */}
          <div className="p-3 rounded-lg bg-[#FFFFFF] border border-[#E2E8F0] shadow-sm space-y-2 pointer-events-none">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-[#0F172A]">BTC / USD</span>
              <span className="text-[10px] font-bold text-[#16A34A]">+2.45%</span>
            </div>
            <div className="h-1.5 w-full bg-[#E2E8F0] rounded-full overflow-hidden">
              <div className="h-full bg-[#EA580C] w-3/4 rounded-full"></div>
            </div>
          </div>
        </div>

        {/* Dark Theme Card */}
        <div 
          onClick={() => {
            if (theme !== "dark") {
              setTheme("dark");
              toast.success("Switched to Dark Mode");
            }
          }}
          className={`p-5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between gap-4 ${
            theme === "dark" 
              ? "bg-primary/5 border-primary ring-2 ring-primary/30 shadow-md" 
              : "bg-background border-card-border hover:border-card-border/80 hover:bg-card-border/10"
          }`}
        >
          <div>
            <div className="flex items-center justify-between mb-3">
              <div className="w-10 h-10 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center">
                <Moon className="w-5 h-5 text-indigo-400" />
              </div>
              {theme === "dark" ? (
                <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-primary text-white shadow-sm">
                  <Check className="w-3.5 h-3.5" /> Active
                </span>
              ) : (
                <span className="text-xs font-medium text-muted">Click to select</span>
              )}
            </div>
            <h4 className="text-base font-bold text-foreground mb-1">Dark Mode</h4>
            <p className="text-xs text-muted leading-relaxed">
              Deep navy workspace designed for reduced eye strain during extended trading sessions and low-light environments.
            </p>
          </div>

          {/* Mini Preview Graphic */}
          <div className="p-3 rounded-lg bg-[#111827] border border-[#1F2937] shadow-sm space-y-2 pointer-events-none">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-[#F9FAFB]">BTC / USD</span>
              <span className="text-[10px] font-bold text-[#10B981]">+2.45%</span>
            </div>
            <div className="h-1.5 w-full bg-[#1F2937] rounded-full overflow-hidden">
              <div className="h-full bg-[#F97316] w-3/4 rounded-full"></div>
            </div>
          </div>
        </div>
      </div>

      <div className="p-4 rounded-lg bg-background border border-card-border flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-2.5 h-2.5 rounded-full bg-success animate-pulse"></div>
          <div>
            <p className="text-xs font-semibold text-foreground">Current Active Mode: <span className="text-primary capitalize">{theme} Mode</span></p>
            <p className="text-[11px] text-muted">Your preference is instantly applied and saved across all pages and sessions.</p>
          </div>
        </div>
        <button
          onClick={() => {
            toggleTheme();
            toast.success(`Switched to ${theme === "dark" ? "Light" : "Dark"} Mode`);
          }}
          className="text-xs font-bold text-primary hover:underline"
        >
          Toggle to {theme === "dark" ? "Light" : "Dark"}
        </button>
      </div>
    </div>
  );

  const renderContent = () => {
    switch (activeTab) {
      case "profile":
        return (
          <div className="flex flex-col gap-6 animate-in fade-in duration-300">
            <div className="p-6 rounded-xl bg-card border border-card-border">
              <h3 className="text-lg font-bold text-foreground mb-1">Profile Information</h3>
              <p className="text-sm text-muted mb-8">Update your account profile information and email address</p>

              <div className="flex items-center gap-6 mb-8">
                <div className="relative">
                  {profile?.profilePicture ? (
                    <img src={profile.profilePicture} alt="Profile" className="w-20 h-20 rounded-full object-cover border border-card-border" />
                  ) : (
                    <div className="w-20 h-20 rounded-full bg-primary flex items-center justify-center text-2xl font-bold text-white">
                      {profile?.name ? profile.name.substring(0, 2).toUpperCase() : 'JD'}
                    </div>
                  )}
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="absolute bottom-0 right-0 p-1.5 rounded-full bg-card border border-card-border text-muted hover:text-foreground hover:border-primary transition-colors"
                  >
                    <Camera className="w-3.5 h-3.5" />
                  </button>
                  <input type="file" ref={fileInputRef} onChange={handlePhotoUpload} accept="image/*" className="hidden" />
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-foreground mb-1">Profile Photo</h4>
                  <p className="text-xs text-muted mb-3">JPG, PNG or GIF. Max size 2MB</p>
                  <div className="flex gap-3">
                    <button onClick={() => fileInputRef.current?.click()} className="px-4 py-1.5 bg-primary text-white text-xs font-medium rounded-md hover:bg-primary-hover transition-colors">
                      Upload Photo
                    </button>
                    <button onClick={handlePhotoRemove} className="px-4 py-1.5 bg-transparent text-muted text-xs font-medium rounded-md hover:text-foreground transition-colors">
                      Remove
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
                <div>
                  <label className="block text-xs font-medium text-muted mb-2">Full Name</label>
                  <input type="text" value={profile?.name || ''} onChange={(e) => setProfile({ ...profile, name: e.target.value })} placeholder="Haris" className="w-full bg-background border border-card-border rounded-lg px-4 py-2 text-sm text-foreground focus:outline-none focus:border-primary transition-colors" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted mb-2">Email Address</label>
                  <input type="email" value={profile?.email || ''} disabled className="w-full bg-background border border-card-border rounded-lg px-4 py-2 text-sm text-foreground opacity-50 cursor-not-allowed transition-colors" />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="block text-xs font-medium text-muted">Phone Number (WhatsApp)</label>
                    {profile?.phoneVerified ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-success">
                        <CheckCircle2 className="w-3 h-3" /> WhatsApp Verified
                      </span>
                    ) : (
                      <span className="text-[10px] text-amber-500 font-medium">
                        Required for WhatsApp Channel
                      </span>
                    )}
                  </div>
                  <input type="tel" value={profile?.phone || ''} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} placeholder="+92 300 1234567" className="w-full bg-background border border-card-border rounded-lg px-4 py-2 text-sm text-foreground focus:outline-none focus:border-primary transition-colors" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted mb-2">Company</label>
                  <input type="text" value={profile?.company || ''} onChange={(e) => setProfile({ ...profile, company: e.target.value })} placeholder="Crypto Trading Inc." className="w-full bg-background border border-card-border rounded-lg px-4 py-2 text-sm text-foreground focus:outline-none focus:border-primary transition-colors" />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-muted mb-2">Role/Position</label>
                  <input type="text" value={profile?.position || ''} onChange={(e) => setProfile({ ...profile, position: e.target.value })} placeholder="Senior Trader" className="w-full bg-background border border-card-border rounded-lg px-4 py-2 text-sm text-foreground focus:outline-none focus:border-primary transition-colors" />
                </div>
              </div>

              <div className="flex justify-end gap-4 border-t border-card-border pt-6">
                <button onClick={() => fetchProfileData()} className="px-5 py-2 text-sm font-medium text-muted hover:text-foreground transition-colors">
                  Cancel
                </button>
                <button disabled={savingProfile} onClick={handleProfileSave} className="px-5 py-2 bg-primary text-white text-sm font-medium rounded-lg hover:bg-primary-hover transition-colors">
                  {savingProfile ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </div>

            {renderThemeSettings()}

            <div className="p-6 rounded-xl border border-danger/30 bg-danger/5">
              <h3 className="text-lg font-bold text-danger mb-1">Danger Zone</h3>
              <p className="text-sm text-muted mb-6">Once you delete your account, there is no going back. Please be certain.</p>
              <button onClick={() => setShowDeleteModal(true)} className="px-5 py-2 bg-danger text-white text-sm font-medium rounded-lg hover:bg-red-600 transition-colors flex items-center gap-2">
                <AlertTriangle className="w-4 h-4" />
                Delete Account
              </button>
            </div>
          </div>
        );
      case "security":
        return (
          <div className="flex flex-col gap-6 animate-in fade-in duration-300">
            <div className="p-6 rounded-xl bg-card border border-card-border">
              <h3 className="text-lg font-bold text-foreground mb-1">Security & Password</h3>
              <p className="text-sm text-muted mb-8">Manage your password and security settings</p>

              <div className="space-y-6 mb-8">
                <div>
                  <div className="flex justify-between mb-2">
                    <label className="block text-xs font-medium text-muted">Current Password</label>
                    <button onClick={handleForgotPassword} className="text-[10px] font-semibold text-primary hover:underline">Forgot Password?</button>
                  </div>
                  <input type="password" value={passwords.current} onChange={(e) => setPasswords({ ...passwords, current: e.target.value })} placeholder="••••••••" className="w-full bg-background border border-card-border rounded-lg px-4 py-2 text-sm text-foreground focus:outline-none focus:border-primary transition-colors" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted mb-2">New Password</label>
                  <input type="password" value={passwords.new} onChange={(e) => setPasswords({ ...passwords, new: e.target.value })} placeholder="••••••••" className="w-full bg-background border border-card-border rounded-lg px-4 py-2 text-sm text-foreground focus:outline-none focus:border-primary transition-colors" />
                  <PasswordStrengthIndicator
                    password={passwords.new}
                    onValidationChange={setIsPasswordStrong}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted mb-2">Confirm New Password</label>
                  <input type="password" value={passwords.confirm} onChange={(e) => setPasswords({ ...passwords, confirm: e.target.value })} placeholder="••••••••" className="w-full bg-background border border-card-border rounded-lg px-4 py-2 text-sm text-foreground focus:outline-none focus:border-primary transition-colors" />
                </div>
              </div>

              <div className="p-5 rounded-lg border border-card-border bg-background flex items-center justify-between mb-8">
                <div className="flex items-start gap-3">
                  <ShieldAlert className={`w-5 h-5 ${twoFactorEnabled ? 'text-success' : 'text-muted'} mt-0.5`} />
                  <div>
                    <h4 className="text-sm font-bold text-foreground mb-1">Two-Factor Authentication</h4>
                    <p className="text-xs text-muted mb-2">Add an extra layer of security to your account with Email OTPs</p>
                    {twoFactorEnabled ? (
                      <span className="flex items-center gap-1 text-xs text-success font-medium">
                        <span className="w-1.5 h-1.5 rounded-full bg-success"></span> Enabled
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 text-xs text-muted font-medium">
                        <span className="w-1.5 h-1.5 rounded-full bg-muted"></span> Disabled
                      </span>
                    )}
                  </div>
                </div>
                <button onClick={toggle2FA} className={`px-4 py-1.5 text-xs font-medium rounded-md transition-colors ${twoFactorEnabled ? 'text-danger hover:bg-danger/10' : 'text-primary bg-primary/10 hover:bg-primary/20'}`}>
                  {twoFactorEnabled ? 'Disable' : 'Enable'}
                </button>
              </div>

              <h4 className="text-sm font-bold text-foreground mb-4">Active Sessions</h4>
              <div className="space-y-3 mb-8">
                {sessions.length > 0 ? sessions.map((sess, i) => (
                  <div key={i} className="p-4 rounded-lg border border-card-border bg-background flex items-center justify-between">
                    <div className="flex items-start gap-3">
                      {sess.device.includes('Mobile') ? <Smartphone className="w-5 h-5 text-muted mt-0.5" /> : <Monitor className="w-5 h-5 text-muted mt-0.5" />}
                      <div>
                        <h4 className="text-sm font-semibold text-foreground mb-1">{sess.browser} on {sess.device}</h4>
                        <p className="text-xs text-muted">IP: {sess.ip || 'Unknown'} • {new Date(sess.createdAt).toLocaleDateString()}</p>
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-2">
                      {i === 0 && <span className="text-xs font-medium text-success bg-success/10 px-2 py-0.5 rounded-sm">Current</span>}
                      {i !== 0 && (
                        <button onClick={() => handleRevokeSession(sess._id)} className="text-[10px] font-bold text-danger hover:underline">
                          Revoke
                        </button>
                      )}
                    </div>
                  </div>
                )) : (
                  <p className="text-xs text-muted">No recent sessions found.</p>
                )}
              </div>

              <div className="flex justify-end border-t border-card-border pt-6">
                <button disabled={savingPassword} onClick={handlePasswordUpdate} className="px-5 py-2 bg-primary text-white text-sm font-medium rounded-lg hover:bg-primary-hover transition-colors">
                  {savingPassword ? 'Updating...' : 'Update Password'}
                </button>
              </div>
            </div>
          </div>
        );
      case "notifications":
        const saveNotifPreferences = async () => {
          setSavingNotifs(true);
          try {
            const res = await fetch('/api/notifications/preferences', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ preferences: notifPrefs }),
            });
            const data = await res.json();
            if (!res.ok) {
              toast.error(data.error || 'Failed to save preferences');
              return;
            }
            setNotifPrefs(data.preferences);
            toast.success('Notification preferences saved!');
          } catch {
            toast.error('Failed to save notification preferences');
          } finally {
            setSavingNotifs(false);
          }
        };

        const resetNotifPreferences = async () => {
          setSavingNotifs(true);
          try {
            const res = await fetch('/api/notifications/preferences', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'reset' }),
            });
            const data = await res.json();
            if (res.ok) {
              setNotifPrefs(data.preferences);
              toast.success('Preferences reset to defaults');
            }
          } catch {
            toast.error('Failed to reset preferences');
          } finally {
            setSavingNotifs(false);
          }
        };

        const togglePushInSettings = async (checked: boolean) => {
          const prev = notifPrefs;
          if (checked) {
            const perm = await requestAndSyncWebPushPermission();
            if (!perm.granted) {
              toast.error('Please allow browser notifications to enable Web Push');
              return;
            }
          } else {
            await disableWebPushOnThisDevice();
          }
          await persistNotifPrefs({ ...prev, channels: { ...prev.channels, webPush: checked } }, prev, `Push notifications ${checked ? 'on' : 'off'}`);
        };

        return (
          <div className="flex flex-col gap-6 animate-in fade-in duration-300">
            <div className="p-6 rounded-xl bg-card border border-card-border">
              <h3 className="text-lg font-bold text-foreground mb-1">Notification Preferences</h3>
              <p className="text-sm text-muted mb-6">Customize your real-time alert channels, WhatsApp Channel access, monitored topics, and batching frequency</p>

              {/* WhatsApp Official Channel Card (Phone-Gated) */}
              <div className="mb-6">
                <WhatsAppChannelCard
                  phone={profile?.phone || ""}
                  phoneVerified={Boolean(profile?.phoneVerified)}
                  whatsappOptIn={Boolean(profile?.whatsappOptIn)}
                  channelEnabled={waChannelInfo.enabled}
                  channelName={waChannelInfo.name}
                  channelUrl={waChannelInfo.url}
                  isEnabledInPrefs={notifPrefs.channels.whatsapp}
                  onToggleChannelPref={(val) =>
                    updateNotifPrefs(p => ({ ...p, channels: { ...p.channels, whatsapp: val } }), `WhatsApp alerts ${val ? 'on' : 'off'}`)
                  }
                  onVerified={(newPhone) => {
                    setProfile((prev: any) => ({ ...prev, phone: newPhone, phoneVerified: true }));
                    setNotifPrefs(p => ({ ...p, channels: { ...p.channels, whatsapp: true } }));
                  }}
                  onSubscribed={() => {
                    setProfile((prev: any) => ({ ...prev, whatsappOptIn: true }));
                    setNotifPrefs(p => ({ ...p, channels: { ...p.channels, whatsapp: true } }));
                  }}
                />
              </div>

              {/* Channel & Digest Toggles */}
              <div className="space-y-4 mb-6">
                {[
                  {
                    key: "email" as const,
                    title: "Email Alerts",
                    desc: "Receive high-impact news and XGBoost predictions via email",
                    checked: notifPrefs.channels.email,
                    onChange: (val: boolean) => updateNotifPrefs(p => ({ ...p, channels: { ...p.channels, email: val } }), `Email alerts ${val ? 'on' : 'off'}`),
                  },
                  {
                    key: "webPush" as const,
                    title: "Push Notifications",
                    desc: "Browser push notifications for urgent alerts",
                    checked: notifPrefs.channels.webPush,
                    onChange: (val: boolean) => void togglePushInSettings(val),
                  },
                  {
                    key: "weeklyReport" as const,
                    title: "Weekly Report",
                    desc: "Summary of market sentiment and predictions",
                    checked: notifPrefs.channels.weeklyReport,
                    onChange: (val: boolean) => updateNotifPrefs(p => ({ ...p, channels: { ...p.channels, weeklyReport: val } }), `Weekly report ${val ? 'on' : 'off'}`),
                  },
                  {
                    key: "priceAlerts" as const,
                    title: "Price Alerts",
                    desc: "Notifications for significant Bitcoin price movements",
                    checked: notifPrefs.channels.priceAlerts,
                    onChange: (val: boolean) => updateNotifPrefs(p => ({ ...p, channels: { ...p.channels, priceAlerts: val } }), `Price alerts ${val ? 'on' : 'off'}`),
                  },
                  {
                    key: "newsDigest" as const,
                    title: "News Digest",
                    desc: "Batched digest of medium & low impact crypto news",
                    checked: notifPrefs.channels.newsDigest,
                    onChange: (val: boolean) => updateNotifPrefs(p => ({ ...p, channels: { ...p.channels, newsDigest: val } }), `News digest ${val ? 'on' : 'off'}`),
                  },
                  {
                    key: "systemUpdates" as const,
                    title: "System Updates",
                    desc: "Updates about model accuracy & pipeline health",
                    checked: notifPrefs.channels.systemUpdates,
                    onChange: (val: boolean) => updateNotifPrefs(p => ({ ...p, channels: { ...p.channels, systemUpdates: val } }), `System updates ${val ? 'on' : 'off'}`),
                  },
                ].map((item) => (
                  <div key={item.key} className="flex items-center justify-between gap-4 p-4 rounded-lg border border-card-border hover:bg-card-border/30 transition-colors">
                    <div className="min-w-0">
                      <h4 className="text-sm font-semibold text-foreground mb-1">{item.title}</h4>
                      <p className="text-xs text-muted">{item.desc}</p>
                    </div>
                    <label className="relative inline-flex shrink-0 items-center cursor-pointer">
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label={item.title}
                        data-testid={`notif-${item.key}`}
                        className="sr-only peer"
                        checked={item.checked}
                        disabled={notifSaveState === "saving"}
                        onChange={(e) => item.onChange(e.target.checked)}
                      />
                      <div className="w-9 h-5 bg-card-border peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-primary"></div>
                    </label>
                  </div>
                ))}
              </div>

              {/* Prioritization, Batching & Monitored Topics */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8 p-4 rounded-xl border border-card-border bg-background/40">
                <div>
                  <label className="block text-xs font-bold text-foreground mb-2">
                    Alert Prioritization & Batching
                  </label>
                  <select
                    value={notifPrefs.batchingMode}
                    onChange={(e) => updateNotifPrefs(p => ({ ...p, batchingMode: e.target.value as BatchingMode }), 'Alert batching')}
                    className="w-full bg-card border border-card-border rounded-lg px-3 py-2 text-xs text-foreground focus:outline-none focus:border-primary cursor-pointer"
                  >
                    <option value="immediate_high_batch_rest">Immediate High Impact + Batch Medium/Low</option>
                    <option value="all_immediate">All Immediate</option>
                    <option value="hourly_digest">Hourly Digest</option>
                    <option value="daily_digest">Daily Digest</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-foreground mb-2">
                    Monitored Topics
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {ALL_MONITORED_TOPICS.map(topic => {
                      const active = notifPrefs.monitoredTopics.includes(topic);
                      return (
                        <button
                          key={topic}
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            updateNotifPrefs(p => {
                              const exists = p.monitoredTopics.includes(topic);
                              const next = exists
                                ? p.monitoredTopics.filter(t => t !== topic)
                                : [...p.monitoredTopics, topic];
                              return { ...p, monitoredTopics: next.length > 0 ? next : [topic] };
                            }, `Topic ${topic}`)
                          }
                          className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border cursor-pointer transition-colors ${
                            active
                              ? "bg-primary/15 border-primary text-primary"
                              : "bg-card border-card-border text-muted hover:text-foreground"
                          }`}
                        >
                          {topic}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-card-border pt-6">
                <p className="text-xs text-muted" data-testid="notif-save-state" aria-live="polite">
                  {notifSaveState === "saving" ? "Saving…" : notifSaveState === "error" ? "Last change was not saved — previous value restored" : "Changes are saved automatically"}
                </p>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={savingNotifs}
                    onClick={() => void resetNotifPreferences()}
                    className="px-4 py-2 text-xs font-semibold text-muted hover:text-foreground transition-colors cursor-pointer"
                  >
                    Reset to Default
                  </button>
                  <button
                    type="button"
                    disabled={savingNotifs}
                    onClick={() => void saveNotifPreferences()}
                    className="px-5 py-2 bg-primary text-white text-sm font-medium rounded-lg hover:bg-primary-hover transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {savingNotifs ? 'Saving...' : 'Save all'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      case "activity":
        return (
          <div className="flex flex-col gap-6 animate-in fade-in duration-300">
            <div className="p-6 rounded-xl bg-card border border-card-border">
              <h3 className="text-lg font-bold text-foreground mb-1">Activity Log</h3>
              <p className="text-sm text-muted mb-8">Recent activity and login history</p>

              <div className="space-y-4 mb-8">
                {loadingActivities ? (
                  <div className="flex justify-center p-4">
                    <AppLoader inline label="Loading" />
                  </div>
                ) : activities.length > 0 ? activities.map((log, i) => (
                  <div key={i} className="p-4 rounded-lg border border-card-border bg-background flex items-center justify-between hover:bg-card-border/30 transition-colors">
                    <div className="flex items-start gap-3">
                      <Activity className={`w-4 h-4 mt-0.5 ${log.type === 'success' ? 'text-primary' : log.type === 'warning' ? 'text-orange-500' : 'text-danger'}`} />
                      <div>
                        <h4 className="text-sm font-semibold text-foreground mb-1">{log.action}</h4>
                        <p className="text-xs text-muted">{new Date(log.createdAt).toLocaleString()} • IP: {log.ip || 'Unknown'}</p>
                      </div>
                    </div>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-sm uppercase ${log.type === 'success' ? 'bg-success/10 text-success' : log.type === 'warning' ? 'bg-orange-500/10 text-orange-500' : 'bg-danger/10 text-danger'
                      }`}>
                      {log.status}
                    </span>
                  </div>
                )) : (
                  <p className="text-xs text-muted">No activities found.</p>
                )}
              </div>

              <div className="flex justify-center border-t border-card-border pt-6">
                <button onClick={() => setActivitiesLimit(activitiesLimit + 5)} className="text-xs font-medium text-muted hover:text-foreground transition-colors">
                  Load More Activities
                </button>
              </div>
            </div>
          </div>
        );
      case "appearance":
        return renderThemeSettings();
      default:
        return null;
    }
  };

  return (
    <DashboardLayout>
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
        className="flex flex-col gap-6"
      >

        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-bold text-foreground mb-1"><span className="text-gradient">Account Settings</span></h2>
            <p className="text-sm text-muted">Manage your Fintrack account and preferences</p>
          </div>
          <button
            onClick={() => signOut({ callbackUrl: '/signin' })}
            className="flex items-center gap-2 px-4 py-2 bg-card border border-card-border text-danger text-sm font-medium rounded-lg hover:bg-danger/10 transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>

        {/* Main Content Layout */}
        <div className="flex flex-col lg:flex-row gap-8 items-start">

          {/* Inner Sidebar */}
          <div className="w-full lg:w-64 shrink-0 flex flex-col gap-2 p-4 rounded-xl bg-card border border-card-border">
            <button
              onClick={() => setActiveTab("profile")}
              className={`flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors text-left cursor-pointer ${activeTab === "profile"
                  ? "bg-primary text-white"
                  : "text-muted hover:bg-background hover:text-foreground"
                }`}
            >
              <User className="w-4 h-4" />
              Profile Information
            </button>
            <button
              onClick={() => setActiveTab("appearance")}
              className={`flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors text-left cursor-pointer ${activeTab === "appearance"
                  ? "bg-primary text-white"
                  : "text-muted hover:bg-background hover:text-foreground"
                }`}
            >
              <Palette className="w-4 h-4" />
              Appearance & Theme
            </button>
            <button
              onClick={() => setActiveTab("security")}
              className={`flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors text-left cursor-pointer ${activeTab === "security"
                  ? "bg-primary text-white"
                  : "text-muted hover:bg-background hover:text-foreground"
                }`}
            >
              <Lock className="w-4 h-4" />
              Security & Password
            </button>
            <button
              onClick={() => setActiveTab("notifications")}
              className={`flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors text-left cursor-pointer ${activeTab === "notifications"
                  ? "bg-primary text-white"
                  : "text-muted hover:bg-background hover:text-foreground"
                }`}
            >
              <Bell className="w-4 h-4" />
              Notifications
            </button>
            <button
              onClick={() => setActiveTab("activity")}
              className={`flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors text-left cursor-pointer ${activeTab === "activity"
                  ? "bg-primary text-white"
                  : "text-muted hover:bg-background hover:text-foreground"
                }`}
            >
              <Activity className="w-4 h-4" />
              Activity Log
            </button>
          </div>

          {/* Tab Content */}
          <div className="flex-1 w-full">
            {/* eslint-disable-next-line react-hooks/refs -- notifSaveSeq is only read inside async save handlers, never during render */}
            {renderContent()}
          </div>

        </div>

        {/* Delete Account Modal */}
        {showDeleteModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              className="bg-card border border-card-border p-6 rounded-xl shadow-2xl max-w-md w-full"
            >
              <h3 className="text-xl font-bold text-foreground mb-2 flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-danger" />
                Delete Account
              </h3>
              <p className="text-sm text-muted mb-6">
                Are you absolutely sure you want to delete your account? This action cannot be undone and all your data will be permanently lost.
              </p>
              <div className="flex justify-end gap-3">
                <button
                  onClick={() => setShowDeleteModal(false)}
                  className="px-4 py-2 text-sm font-medium text-foreground hover:bg-card-border rounded-lg transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleDeleteAccount}
                  className="px-4 py-2 bg-danger text-white text-sm font-medium rounded-lg hover:bg-red-600 transition-colors"
                >
                  Confirm Delete
                </button>
              </div>
            </motion.div>
          </div>
        )}

        {/* 2FA Setup Modal */}
        {show2FAModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              className="bg-card border border-card-border p-6 rounded-xl shadow-2xl max-w-md w-full"
            >
              <h3 className="text-xl font-bold text-foreground mb-2">Verify 2FA Setup</h3>
              <p className="text-sm text-muted mb-6">
                We've sent a 6-digit verification code to your email. Enter it below to enable Two-Factor Authentication.
              </p>
              <input
                type="text"
                maxLength={6}
                value={twoFactorSetupCode}
                onChange={(e) => setTwoFactorSetupCode(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder="123456"
                className="w-full bg-background border border-card-border rounded-lg px-4 py-3 text-center text-2xl font-bold tracking-widest text-foreground focus:outline-none focus:border-primary transition-colors mb-6"
              />
              <div className="flex justify-end gap-3">
                <button
                  onClick={() => { setShow2FAModal(false); setTwoFactorSetupCode(""); }}
                  className="px-4 py-2 text-sm font-medium text-foreground hover:bg-card-border rounded-lg transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleVerify2FASetup}
                  disabled={twoFactorSetupCode.length !== 6 || verifying2FA}
                  className="px-4 py-2 bg-primary text-white text-sm font-medium rounded-lg hover:bg-primary-hover transition-colors disabled:opacity-50"
                >
                  {verifying2FA ? 'Verifying...' : 'Verify & Enable'}
                </button>
              </div>
            </motion.div>
          </div>
        )}

        {/* Forgot Password Modal */}
        {showForgotPwdModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              className="bg-card border border-card-border p-6 rounded-xl shadow-2xl max-w-md w-full"
            >
              <h3 className="text-xl font-bold text-foreground mb-2">Reset Password</h3>
              <p className="text-sm text-muted mb-6">
                Enter the 6-digit code sent to your email and your new password.
              </p>
              <div className="space-y-4 mb-6">
                <div>
                  <label className="block text-xs font-medium text-muted mb-2">Verification Code</label>
                  <input
                    type="text"
                    maxLength={6}
                    value={forgotPwdState.code}
                    onChange={(e) => setForgotPwdState({ ...forgotPwdState, code: e.target.value.replace(/[^0-9]/g, '') })}
                    placeholder="123456"
                    className="w-full bg-background border border-card-border rounded-lg px-4 py-3 text-center text-xl font-bold tracking-widest text-foreground focus:outline-none focus:border-primary transition-colors"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted mb-2">New Password</label>
                  <input
                    type="password"
                    value={forgotPwdState.newPassword}
                    onChange={(e) => setForgotPwdState({ ...forgotPwdState, newPassword: e.target.value })}
                    placeholder="••••••••"
                    className="w-full bg-background border border-card-border rounded-lg px-4 py-3 text-sm text-foreground focus:outline-none focus:border-primary transition-colors"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-3">
                <button
                  onClick={() => { setShowForgotPwdModal(false); setForgotPwdState({ code: '', newPassword: '', loading: false }); }}
                  className="px-4 py-2 text-sm font-medium text-foreground hover:bg-card-border rounded-lg transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleResetPassword}
                  disabled={forgotPwdState.code.length !== 6 || forgotPwdState.newPassword.length < 6 || forgotPwdState.loading}
                  className="px-4 py-2 bg-primary text-white text-sm font-medium rounded-lg hover:bg-primary-hover transition-colors disabled:opacity-50"
                >
                  {forgotPwdState.loading ? 'Resetting...' : 'Reset Password'}
                </button>
              </div>
            </motion.div>
          </div>
        )}

      </motion.div>
    </DashboardLayout>
  );
}

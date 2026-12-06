import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  sendPasswordResetEmail,
  signOut,
  User as FirebaseUser,
} from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase.ts';
import { syncUserToForgexpay } from '../lib/forgexpay.ts';
import { ApiError, apiRequest, getAppSessionToken, setAppSessionToken } from '../lib/api.ts';

export type RoleCode = 'SUPER_ADMIN' | 'FINANCE_ADMIN' | 'ADMIN_HQ' | 'EMPLOYEE' | 'CLIENT';

export interface ProfileUser {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  photoUrl: string | null;
  roles: RoleCode[];
  mfaEnabled: boolean;
  lastReauthAt: string | null;
}

export interface ActiveReceivingSummary {
  id: string;
  accountCode: string;
  upiId: string;
  displayPayeeName: string;
  manualCheckAttested: boolean;
}

export interface MerchantMeta {
  name: string;
  business: string;
  email: string;
  currency?: string;
  descriptor?: string;
  isSandbox?: boolean;
}

interface BackendProfilePayload {
  user: ProfileUser;
  unreadNotifications: number;
  activeReceivingConfigured: boolean;
  activeReceivingSummary?: ActiveReceivingSummary | null;
}

interface SessionAuthPayload extends BackendProfilePayload {
  token: string;
}

interface AuthContextValue {
  firebaseUser: FirebaseUser | null;
  profile: ProfileUser | null;
  isSandboxSession: boolean;
  merchantMeta: MerchantMeta | null;
  unreadNotifications: number;
  activeReceivingConfigured: boolean;
  activeReceivingSummary: ActiveReceivingSummary | null;
  loading: boolean;
  authError: string | null;
  clearAuthError: () => void;
  signInWithGoogle: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<boolean>;
  signUpWithEmail: (displayName: string, email: string, password: string) => Promise<boolean>;
  sendPasswordReset: (email: string) => Promise<boolean>;
  enterSandboxSession: (meta: MerchantMeta) => void;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  hasAnyRole: (...roles: RoleCode[]) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function getFirebaseErrorCode(err: unknown): string {
  return typeof err === 'object' && err !== null && 'code' in err
    ? String((err as { code?: unknown }).code)
    : '';
}

function formatFirebaseAuthError(err: unknown): string {
  const code = getFirebaseErrorCode(err);

  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'The email address or password you entered is incorrect.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/email-already-in-use':
      return 'An account with this email address already exists. Try signing in instead.';
    case 'auth/weak-password':
      return 'Choose a stronger password with at least 6 characters.';
    case 'auth/too-many-requests':
      return 'Too many unsuccessful attempts. Please wait a few minutes and try again.';
    case 'auth/popup-closed-by-user':
      return 'Google sign-in window was closed before completing authentication.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in popup. Allow popups for this site and try again.';
    case 'auth/unauthorized-domain': {
      const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      return `Google sign-in is not yet authorized for "${host}". Add "${host}" in Firebase Console → Authentication → Settings → Authorized domains, or sign in with your email and password below.`;
    }
    case 'auth/account-exists-with-different-credential':
      return 'An account with this email already exists using a different sign-in method.';
    case 'auth/user-disabled':
      return 'This account has been disabled.';
    case 'auth/operation-not-allowed':
      return 'Firebase Email/Password sign-in is disabled in Firebase Console. Sign in via workspace email/password or Google.';
    case 'auth/network-request-failed':
      return 'Network connection failed while contacting the authentication service.';
    default:
      return err instanceof Error ? err.message : 'Authentication could not be completed.';
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [profile, setProfile] = useState<ProfileUser | null>(null);
  const [isSandboxSession, setIsSandboxSession] = useState(false);
  const [merchantMeta, setMerchantMeta] = useState<MerchantMeta | null>(null);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [activeReceivingConfigured, setActiveReceivingConfigured] = useState(false);
  const [activeReceivingSummary, setActiveReceivingSummary] =
    useState<ActiveReceivingSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const signingUpRef = useRef(false);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  const applyProfilePayload = useCallback((data: BackendProfilePayload) => {
    setProfile(data.user);
    setIsSandboxSession(false);
    setMerchantMeta(null);
    setUnreadNotifications(data.unreadNotifications);
    setActiveReceivingConfigured(data.activeReceivingConfigured);
    setActiveReceivingSummary(data.activeReceivingSummary ?? null);
    setAuthError(null);
  }, []);

  const loadBackendProfile = useCallback(
    async (fbUserOverride?: FirebaseUser | null) => {
      try {
        const data = await apiRequest<BackendProfilePayload>('/me');
        applyProfilePayload(data);
      } catch (err) {
        const currentFb = fbUserOverride ?? auth.currentUser;
        if (
          currentFb &&
          err instanceof ApiError &&
          (err.code === 'STATIC_HOST_NO_API' || err.status === 404)
        ) {
          const email = (currentFb.email || '').trim().toLowerCase();
          const isPrimaryAdmin = Boolean(
            currentFb.emailVerified && email === 'deepakkairoy7gmska@gmail.com'
          );
          applyProfilePayload({
            user: {
              id: `fb_${currentFb.uid}`,
              uid: currentFb.uid,
              email,
              displayName: currentFb.displayName || email.split('@')[0] || 'User',
              photoUrl: currentFb.photoURL || null,
              roles: isPrimaryAdmin ? ['SUPER_ADMIN'] : ['CLIENT'],
              mfaEnabled: false,
              lastReauthAt: null,
            },
            unreadNotifications: 0,
            activeReceivingConfigured: false,
            activeReceivingSummary: null,
          });
          return;
        }
        console.error('Failed to sync profile:', err);
        setAuthError(err instanceof Error ? err.message : 'Unable to load session profile.');
      }
    },
    [applyProfilePayload]
  );

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      if (fbUser) {
        setAppSessionToken(null);
        if (signingUpRef.current) {
          setLoading(false);
          return;
        }
        if (fbUser.emailVerified) {
          void syncUserToForgexpay(fbUser).catch((err) => {
            console.warn('ForgexPay Firestore profile sync warning:', err);
          });
        }
        await loadBackendProfile(fbUser);
      } else if (!getAppSessionToken()) {
        setProfile(null);
        setIsSandboxSession(false);
        setMerchantMeta(null);
        setUnreadNotifications(0);
        setActiveReceivingSummary(null);
      }
      setLoading(false);
    });
    return () => unsub();
  }, [loadBackendProfile]);

  const signInWithGoogle = async () => {
    setAuthError(null);
    setAppSessionToken(null);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err: unknown) {
      setAuthError(formatFirebaseAuthError(err));
    }
  };

  const signInWithEmail = async (email: string, password: string): Promise<boolean> => {
    setAuthError(null);
    const trimmedEmail = email.trim();
    try {
      await signInWithEmailAndPassword(auth, trimmedEmail, password);
      return true;
    } catch (firebaseErr: unknown) {
      const code = getFirebaseErrorCode(firebaseErr);
      if (
        code === 'auth/operation-not-allowed' ||
        code === 'auth/user-not-found' ||
        code === 'auth/invalid-credential'
      ) {
        try {
          const res = await apiRequest<SessionAuthPayload>('/auth/signin', {
            method: 'POST',
            body: { email: trimmedEmail, password },
          });
          setAppSessionToken(res.token);
          applyProfilePayload(res);
          return true;
        } catch (backendErr: unknown) {
          if (
            backendErr instanceof ApiError &&
            (backendErr.code === 'STATIC_HOST_NO_API' || backendErr.status === 404)
          ) {
            setAuthError(
              'Email/password backend sign-in requires the API server (Vercel, Cloudflare Pages Functions, or Node server). Use Google Sign-In on pure static hosts.'
            );
            return false;
          }
          if (code === 'auth/operation-not-allowed') {
            setAuthError(
              backendErr instanceof Error
                ? backendErr.message
                : 'The email address or password you entered is incorrect.'
            );
            return false;
          }
        }
      }
      setAuthError(formatFirebaseAuthError(firebaseErr));
      return false;
    }
  };

  const signUpWithEmail = async (
    displayName: string,
    email: string,
    password: string
  ): Promise<boolean> => {
    setAuthError(null);
    const trimmedName = displayName.trim();
    const trimmedEmail = email.trim();
    signingUpRef.current = true;
    try {
      const cred = await createUserWithEmailAndPassword(auth, trimmedEmail, password);
      if (trimmedName) {
        await updateProfile(cred.user, { displayName: trimmedName });
        await cred.user.reload();
        await cred.user.getIdToken(true);
      }
      await loadBackendProfile(cred.user);
      return true;
    } catch (firebaseErr: unknown) {
      const code = getFirebaseErrorCode(firebaseErr);
      if (code === 'auth/operation-not-allowed') {
        try {
          const res = await apiRequest<SessionAuthPayload>('/auth/signup', {
            method: 'POST',
            body: { displayName: trimmedName, email: trimmedEmail, password },
          });
          setAppSessionToken(res.token);
          applyProfilePayload(res);
          return true;
        } catch (backendErr: unknown) {
          if (
            backendErr instanceof ApiError &&
            (backendErr.code === 'STATIC_HOST_NO_API' || backendErr.status === 404)
          ) {
            setAuthError(
              'Email/password registration requires the API server (Vercel, Cloudflare Pages Functions, or Node server). Use Google Sign-In on pure static hosts.'
            );
            return false;
          }
          setAuthError(
            backendErr instanceof Error
              ? backendErr.message
              : 'Unable to create your workspace account.'
          );
          return false;
        }
      }
      setAuthError(formatFirebaseAuthError(firebaseErr));
      return false;
    } finally {
      signingUpRef.current = false;
    }
  };

  const sendPasswordReset = async (email: string): Promise<boolean> => {
    setAuthError(null);
    try {
      await sendPasswordResetEmail(auth, email.trim());
      return true;
    } catch (err: unknown) {
      if (getFirebaseErrorCode(err) === 'auth/operation-not-allowed') {
        setAuthError(
          'Password reset emails require Email/Password sign-in to be enabled in Firebase Console, or you can sign in with Google or register a new email account.'
        );
        return false;
      }
      setAuthError(formatFirebaseAuthError(err));
      return false;
    }
  };

  const enterSandboxSession = useCallback((meta: MerchantMeta) => {
    setMerchantMeta(meta);
    setIsSandboxSession(true);
    setProfile({
      id: 'sandbox-merchant',
      uid: 'sandbox-merchant',
      email: meta.email,
      displayName: meta.name,
      photoUrl: null,
      roles: ['CLIENT'],
      mfaEnabled: false,
      lastReauthAt: null,
    });
    setAuthError(null);
  }, []);

  const logout = async () => {
    setAppSessionToken(null);
    if (firebaseUser) {
      await signOut(auth);
    }
    setProfile(null);
    setIsSandboxSession(false);
    setMerchantMeta(null);
    setUnreadNotifications(0);
    setActiveReceivingConfigured(false);
    setActiveReceivingSummary(null);
  };

  const hasAnyRole = useCallback(
    (...allowed: RoleCode[]) => {
      if (!profile) return false;
      return profile.roles.some((r) => allowed.includes(r));
    },
    [profile]
  );

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        isSandboxSession,
        merchantMeta,
        unreadNotifications,
        activeReceivingConfigured,
        activeReceivingSummary,
        loading,
        authError,
        clearAuthError,
        signInWithGoogle,
        signInWithEmail,
        signUpWithEmail,
        sendPasswordReset,
        enterSandboxSession,
        logout,
        refreshProfile: loadBackendProfile,
        hasAnyRole,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

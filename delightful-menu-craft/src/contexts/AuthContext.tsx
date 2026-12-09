import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { backend, type AppUser, type UserRole } from '@/lib/backend';
import { leaveWorkspace } from '@/lib/workspaceSync';

export type { UserRole };

// The OAuth round-trip leaves and re-enters the app, so the deep link the user
// originally asked for can't ride on router state. Same tab => sessionStorage.
const REDIRECT_KEY = 'mm.auth.redirect';

/** Read-and-clear the path to return to after a Microsoft sign-in. */
export function takeAuthRedirect(): string {
  const target = sessionStorage.getItem(REDIRECT_KEY);
  sessionStorage.removeItem(REDIRECT_KEY);
  return target || '/';
}

interface AuthContextValue {
  user: AppUser | null;
  role: UserRole | null;
  isAdmin: boolean;
  loading: boolean; // true until the initial session AND role check resolve
  signInWithMicrosoft: (from: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

async function fetchRole(): Promise<UserRole | null> {
  try {
    return await backend.getMyRole();
  } catch (error) {
    // A silent failure here degrades an admin to member-level UI, so say so.
    console.error('[auth] could not load role', error);
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(null);
  const [role, setRole] = useState<UserRole | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Resolve role before clearing `loading` so route guards don't flicker.
    const resolve = async (u: AppUser | null) => {
      setUser(u);
      setRole(u ? await fetchRole() : null);
    };

    backend.auth.getUser().then(async (u) => {
      await resolve(u);
      setLoading(false);
    });

    return backend.auth.onUserChange((u) => {
      void resolve(u);
    });
  }, []);

  const signInWithMicrosoft: AuthContextValue['signInWithMicrosoft'] = async (from) => {
    sessionStorage.setItem(REDIRECT_KEY, from);
    const { error } = await backend.auth.signInWithMicrosoft(`${window.location.origin}/login`);
    if (error) sessionStorage.removeItem(REDIRECT_KEY);
    // On success the browser navigates away; only failures return here.
    return { error };
  };

  const signOut = async () => {
    // Release any held edit lock while the session is still valid, then sign out.
    await leaveWorkspace();
    await backend.auth.signOut();
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        role,
        isAdmin: role === 'admin',
        loading,
        signInWithMicrosoft,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}

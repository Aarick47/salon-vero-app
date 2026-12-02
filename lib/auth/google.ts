import * as WebBrowser from 'expo-web-browser';
import { makeRedirectUri } from 'expo-auth-session';
import type { User } from '@supabase/supabase-js';
import { supabase } from '@/lib/api/supabase';

WebBrowser.maybeCompleteAuthSession();

const GOOGLE_AUTH_CALLBACK_PATH = 'auth/callback';
const NATIVE_GOOGLE_AUTH_CALLBACK = `saloonveroapp://${GOOGLE_AUTH_CALLBACK_PATH}`;

export function buildRedirectUri(): string {
  return makeRedirectUri({
    scheme: 'saloonveroapp',
    path: GOOGLE_AUTH_CALLBACK_PATH,
    native: NATIVE_GOOGLE_AUTH_CALLBACK,
  });
}

// Password recovery links reuse the same callback route; auth/callback inspects
// the `type` param to route recovery sessions to the set-new-password screen.
export function buildPasswordResetRedirectUri(): string {
  return buildRedirectUri();
}

export type GoogleResult = { ok: true } | { ok: false; message: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Google sign-in could not be completed.';
}

function isExpectedCallback(callbackUrl: string, redirectTo: string): boolean {
  const callbackBase = callbackUrl.split(/[?#]/, 1)[0].replace(/\/+$/, '');
  const redirectBase = redirectTo.replace(/\/+$/, '');
  return callbackBase === redirectBase;
}

function getCallbackParams(callbackUrl: string) {
  const params = new URLSearchParams();
  const [urlWithoutHash, hash = ''] = callbackUrl.split('#');
  const query = urlWithoutHash.split('?')[1] ?? '';

  for (const [key, value] of new URLSearchParams(query)) params.set(key, value);
  for (const [key, value] of new URLSearchParams(hash)) params.set(key, value);

  return params;
}

function googleProfileName(user: User): string | null {
  const metadataName = user.user_metadata?.full_name ?? user.user_metadata?.name;
  return typeof metadataName === 'string' && metadataName.trim() ? metadataName.trim() : null;
}

async function ensureGoogleProfile(user: User): Promise<GoogleResult> {
  const { data: profile, error: readError } = await supabase
    .from('profiles')
    .select('id')
    .eq('id', user.id)
    .maybeSingle();

  if (readError) return { ok: false, message: `Could not load your account profile: ${readError.message}` };
  if (profile) return { ok: true };

  const { error: insertError } = await supabase.from('profiles').insert({
    id: user.id,
    role: 'user',
    full_name: googleProfileName(user),
    email: user.email ?? null,
  });

  // A database trigger or another concurrent callback may have created it.
  if (insertError?.code === '23505') {
    const { data: existingProfile, error: confirmError } = await supabase
      .from('profiles')
      .select('id')
      .eq('id', user.id)
      .maybeSingle();
    if (confirmError) return { ok: false, message: `Could not verify your account profile: ${confirmError.message}` };
    if (existingProfile) return { ok: true };
  }
  if (insertError) return { ok: false, message: `Could not create your account profile: ${insertError.message}` };
  return { ok: true };
}

async function finishGoogleSession(user: User | null): Promise<GoogleResult> {
  if (!user) return { ok: false, message: 'Google did not return an account.' };
  const profileResult = await ensureGoogleProfile(user);
  if (profileResult.ok) return profileResult;

  const { error: signOutError } = await supabase.auth.signOut();
  if (signOutError) {
    return {
      ok: false,
      message: `${profileResult.message} Sign-out also failed; please close the app and try again.`,
    };
  }
  return profileResult;
}

export async function createSessionFromAuthCallback(callbackUrl: string): Promise<GoogleResult> {
  try {
    const params = getCallbackParams(callbackUrl);
    const authError = params.get('error_description') ?? params.get('error') ?? params.get('error_code');
    if (authError) return { ok: false, message: authError };

    const access_token = params.get('access_token');
    const refresh_token = params.get('refresh_token');
    if (access_token && refresh_token) {
      const { data, error } = await supabase.auth.setSession({ access_token, refresh_token });
      if (error) return { ok: false, message: error.message };
      return finishGoogleSession(data.user);
    }

    const code = params.get('code');
    if (code) {
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) return { ok: false, message: error.message };
      return finishGoogleSession(data.user);
    }

    return { ok: false, message: 'No session returned from Google.' };
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
}

export async function signInWithGoogle(): Promise<GoogleResult> {
  try {
    const redirectTo = buildRedirectUri();
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo, skipBrowserRedirect: true },
    });
    if (error || !data?.url) return { ok: false, message: error?.message ?? 'Could not start Google sign-in.' };

    const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo, { createTask: false });
    if (result.type !== 'success' || !result.url) return { ok: false, message: 'Sign-in was cancelled.' };
    if (!isExpectedCallback(result.url, redirectTo)) {
      return { ok: false, message: 'Google returned to an unexpected page. Check the Supabase redirect URL settings.' };
    }

    return createSessionFromAuthCallback(result.url);
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
}

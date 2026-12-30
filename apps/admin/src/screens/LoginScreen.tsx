import type { Locale } from '@pos/i18n';
import { Alert, Button, Card, Input, normalizeBurmeseDigits } from '@pos/ui';
import { KeyRound, Lock, Mail, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { AdminApiError, type PlatformLoginInput } from '../api/client';
import { adminText, sharedText, translateApiError } from '../i18n/adminStrings';

export interface LoginErrorState {
  code: string;
  requestId?: string | undefined;
}

export interface LoginScreenProps {
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  onLogin: (input: PlatformLoginInput) => Promise<void>;
  initialError?: LoginErrorState | null | undefined;
  sessionExpired?: boolean | undefined;
}

export function LoginScreen({
  locale,
  onLocaleChange,
  onLogin,
  initialError = null,
  sessionExpired = false,
}: LoginScreenProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [apiError, setApiError] = useState<LoginErrorState | null>(initialError);
  const [fieldErrors, setFieldErrors] = useState<{
    email?: string | undefined;
    password?: string | undefined;
    totp?: string | undefined;
  }>({});

  const handleTotpChange = (raw: string) => {
    const digitsOnly = normalizeBurmeseDigits(raw).replace(/\D/g, '').slice(0, 6);
    setTotp(digitsOnly);
    if (fieldErrors.totp) {
      setFieldErrors((prev) => ({ ...prev, totp: undefined }));
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setApiError(null);

    const nextErrors: {
      email?: string | undefined;
      password?: string | undefined;
      totp?: string | undefined;
    } = {};

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      nextErrors.email = sharedText(locale, 'common:form.required');
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      nextErrors.email = sharedText(locale, 'common:form.invalidEmail');
    }

    if (!password) {
      nextErrors.password = sharedText(locale, 'common:form.required');
    }

    if (!/^\d{6}$/.test(totp)) {
      nextErrors.totp = adminText(locale, 'login.totpInvalid');
    }

    if (nextErrors.email || nextErrors.password || nextErrors.totp) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      await onLogin({ email: trimmedEmail, password, totp });
    } catch (err) {
      if (err instanceof AdminApiError) {
        setApiError({ code: err.code, requestId: err.requestId });
      } else {
        setApiError({ code: 'UNKNOWN_ERROR' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const errorBannerText = apiError ? translateApiError(locale, apiError.code) : null;

  return (
    <div className="admin-login-shell" lang={locale}>
      <div className="admin-login-topbar">
        <div
          className="admin-lang-toggle"
          role="group"
          aria-label={adminText(locale, 'languageSwitcherLabel')}
        >
          <button
            type="button"
            className={`admin-lang-btn${locale === 'en' ? ' admin-lang-btn--active' : ''}`}
            aria-pressed={locale === 'en'}
            onClick={() => onLocaleChange('en')}
          >
            {sharedText(locale, 'common:language.en')}
          </button>
          <button
            type="button"
            className={`admin-lang-btn${locale === 'my' ? ' admin-lang-btn--active' : ''}`}
            aria-pressed={locale === 'my'}
            onClick={() => onLocaleChange('my')}
          >
            {sharedText(locale, 'common:language.my')}
          </button>
        </div>
      </div>

      <Card className="admin-login-card" padding="lg">
        <div className="admin-login-header">
          <div className="admin-brand">
            <span className="admin-brand-icon" aria-hidden="true">
              <ShieldCheck size={22} />
            </span>
            <div className="admin-brand-text">
              <h1 className="admin-brand-title">{sharedText(locale, 'settings:admin.title')}</h1>
              <p className="admin-brand-subtitle">{adminText(locale, 'brandSubtitle')}</p>
            </div>
          </div>
          <p className="admin-page-subtitle">{adminText(locale, 'login.subtitle')}</p>
        </div>

        <form className="admin-login-form" onSubmit={handleSubmit} noValidate>
          {sessionExpired && !errorBannerText ? (
            <Alert variant="warning">{adminText(locale, 'login.sessionExpired')}</Alert>
          ) : null}

          {errorBannerText ? (
            <Alert variant="danger" data-error-code={apiError?.code}>
              <div>{errorBannerText}</div>
              {apiError?.requestId ? (
                <div className="admin-subtext admin-mono">
                  {adminText(locale, 'login.requestIdLabel', { id: apiError.requestId })}
                </div>
              ) : null}
            </Alert>
          ) : null}

          <Input
            label={adminText(locale, 'login.emailLabel')}
            type="email"
            name="email"
            autoComplete="username"
            required
            placeholder={adminText(locale, 'login.emailPlaceholder')}
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (fieldErrors.email) {
                setFieldErrors((prev) => ({ ...prev, email: undefined }));
              }
            }}
            leadingAddon={<Mail size={18} />}
            error={fieldErrors.email}
            disabled={submitting}
          />

          <Input
            label={adminText(locale, 'login.passwordLabel')}
            type="password"
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              if (fieldErrors.password) {
                setFieldErrors((prev) => ({ ...prev, password: undefined }));
              }
            }}
            leadingAddon={<Lock size={18} />}
            error={fieldErrors.password}
            disabled={submitting}
          />

          <Input
            label={adminText(locale, 'login.totpLabel')}
            type="text"
            name="totp"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            required
            placeholder={adminText(locale, 'login.totpPlaceholder')}
            hint={adminText(locale, 'login.totpHint')}
            value={totp}
            onChange={(event) => handleTotpChange(event.target.value)}
            leadingAddon={<KeyRound size={18} />}
            error={fieldErrors.totp}
            disabled={submitting}
            className="tabular-nums"
          />

          <Button type="submit" variant="primary" size="md" fullWidth loading={submitting}>
            {adminText(locale, 'login.submit')}
          </Button>

          <p className="admin-login-notice">{adminText(locale, 'login.memoryNotice')}</p>
        </form>
      </Card>
    </div>
  );
}

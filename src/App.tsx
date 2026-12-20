import { useEffect, useRef, useState } from 'react';
import {
  BellRing,
  ChevronDown,
  Coins,
  Compass,
  FileSpreadsheet,
  Globe,
  LogOut,
  Menu,
  Moon,
  Sun,
  TrendingUp,
  User,
  X,
} from 'lucide-react';
import { AiStudyStudioView } from './components/AiStudyStudioView';
import { AuthView } from './components/AuthView';
import { BookkeepingView, type BookTab } from './components/BookkeepingView';
import { BusinessModulesView } from './components/BusinessModulesView';
import { CoinCursorOverlay } from './components/CoinCursorOverlay';
import { CuanRapiLogoMark, CuanRapiWordmark } from './components/CuanRapiBrand';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FloatingWhatsAppWidget } from './components/FloatingWhatsAppWidget';
import { FoundersView } from './components/FoundersView';
import { LandingHero } from './components/LandingHero';
import { OnboardingTourModal } from './components/OnboardingTourModal';
import { PackagesAndConsultationView } from './components/PackagesAndConsultationView';
import { BUSINESS_MODULES } from './data/businessModules';
import { useGlobalSync } from './hooks/useGlobalSync';
import { TRANSLATIONS } from './i18n/translations';
import { sortTransactionsNewest } from './utils/accountingEngine';
import type {
  Appointment,
  BookkeepingAdjustments,
  FounderSession,
  Language,
  Transaction,
  UserProfile,
} from './types';

type ActivePage = 'home' | 'modules' | 'aistudio' | 'bookkeeping' | 'packages' | 'founders' | 'auth';

export default function App() {
  const [language, setLanguage] = useState<Language>(() => {
    try {
      const saved = localStorage.getItem('cuanrapi_lang');
      if (saved === 'en' || saved === 'zh' || saved === 'id') return saved;
    } catch {
      // Ignore storage error
    }
    return 'id';
  });

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('cuanrapi_theme') === 'dark';
    } catch {
      return false;
    }
  });

  const [coinCursorEnabled, setCoinCursorEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('cuanrapi_coin_cursor');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });

  const [activePage, setActivePage] = useState<ActivePage>(() => {
    try {
      const saved = sessionStorage.getItem('cuanrapi_active_page');
      if (
        saved === 'home' ||
        saved === 'modules' ||
        saved === 'aistudio' ||
        saved === 'bookkeeping' ||
        saved === 'packages' ||
        saved === 'founders' ||
        saved === 'auth'
      ) {
        return saved;
      }
    } catch {
      // Ignore storage error
    }
    return 'home';
  });
  const [selectedModuleId, setSelectedModuleId] = useState<string>(BUSINESS_MODULES[0].id);
  const [bookkeepingTab, setBookkeepingTab] = useState<BookTab>(() => {
    try {
      const saved = sessionStorage.getItem('cuanrapi_book_tab');
      if (
        saved === 'overview' ||
        saved === 'history' ||
        saved === 'journal' ||
        saved === 'ledger' ||
        saved === 'trialBalance' ||
        saved === 'adjustments' ||
        saved === 'incomeStatement' ||
        saved === 'balanceSheet'
      ) {
        return saved;
      }
    } catch {
      // Ignore storage error
    }
    return 'overview';
  });
  const [modulesMenuOpen, setModulesMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);

  const [token, setToken] = useState<string | null>(() => {
    try {
      return localStorage.getItem('cuanrapi_token');
    } catch {
      return null;
    }
  });
  const [user, setUser] = useState<UserProfile | null>(() => {
    try {
      const savedToken = localStorage.getItem('cuanrapi_token');
      if (!savedToken) return null;
      const savedUser = localStorage.getItem('cuanrapi_user');
      return savedUser ? (JSON.parse(savedUser) as UserProfile) : null;
    } catch {
      return null;
    }
  });
  const [authLoading, setAuthLoading] = useState<boolean>(() => {
    try {
      return Boolean(localStorage.getItem('cuanrapi_token'));
    } catch {
      return false;
    }
  });
  const [founderSession, setFounderSession] = useState<FounderSession | null>(() => {
    try {
      const saved = localStorage.getItem('cuanrapi_founder_session');
      if (saved) {
        const parsed = JSON.parse(saved) as FounderSession;
        if (parsed?.token && parsed?.founderName) return parsed;
      }
      return null;
    } catch {
      return null;
    }
  });
  const [foundersInitialTab, setFoundersInitialTab] = useState<'profile' | 'console'>(() => {
    try {
      const saved = localStorage.getItem('cuanrapi_founder_session');
      return saved ? 'console' : 'profile';
    } catch {
      return 'profile';
    }
  });
  const [transactions, setTransactions] = useState<Transaction[]>(() => {
    try {
      const savedToken = localStorage.getItem('cuanrapi_token');
      const savedUserRaw = localStorage.getItem('cuanrapi_user');
      if (!savedToken || !savedUserRaw) return [];
      const parsedUser = JSON.parse(savedUserRaw) as UserProfile;
      if (!parsedUser?.id) return [];
      const cachedTxs = localStorage.getItem(`cuanrapi_tx_cache_${parsedUser.id}`);
      const parsedTxs = cachedTxs ? JSON.parse(cachedTxs) : [];
      return Array.isArray(parsedTxs) ? sortTransactionsNewest(parsedTxs) : [];
    } catch {
      return [];
    }
  });
  const [adjustments, setAdjustments] = useState<BookkeepingAdjustments>(() => {
    try {
      const savedToken = localStorage.getItem('cuanrapi_token');
      const savedUserRaw = localStorage.getItem('cuanrapi_user');
      if (!savedToken || !savedUserRaw) return { depreciation: 0, accruedExpense: 0 };
      const parsedUser = JSON.parse(savedUserRaw) as UserProfile;
      if (!parsedUser?.id) return { depreciation: 0, accruedExpense: 0 };
      const cachedAdj = localStorage.getItem(`cuanrapi_adj_cache_${parsedUser.id}`);
      if (!cachedAdj) return { depreciation: 0, accruedExpense: 0 };
      const parsedAdj = JSON.parse(cachedAdj) as Partial<BookkeepingAdjustments>;
      return {
        depreciation: Number(parsedAdj?.depreciation) || 0,
        accruedExpense: Number(parsedAdj?.accruedExpense) || 0,
      };
    } catch {
      return { depreciation: 0, accruedExpense: 0 };
    }
  });
  const [sessionNeedsReconnect, setSessionNeedsReconnect] = useState(false);
  const [sessionReconnectReason, setSessionReconnectReason] = useState('');
  const [reconnectingSession, setReconnectingSession] = useState(false);
  const [showTour, setShowTour] = useState(false);
  const [globalAccAlert, setGlobalAccAlert] = useState<Appointment | null>(null);

  const t = TRANSLATIONS[language];

  // Close profile dropdown on outside click
  useEffect(() => {
    if (!profileMenuOpen) return;
    const handleOutside = (ev: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(ev.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [profileMenuOpen]);

  // Sync dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('cuanrapi_theme', darkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage error
    }
  }, [darkMode]);

  useEffect(() => {
    try {
      localStorage.setItem('cuanrapi_lang', language);
    } catch {
      // Ignore storage error
    }
  }, [language]);

  useEffect(() => {
    try {
      localStorage.setItem('cuanrapi_coin_cursor', coinCursorEnabled ? '1' : '0');
    } catch {
      // Ignore storage error
    }
  }, [coinCursorEnabled]);

  useEffect(() => {
    try {
      sessionStorage.setItem('cuanrapi_active_page', activePage);
    } catch {
      // Ignore storage error
    }
  }, [activePage]);

  useEffect(() => {
    try {
      sessionStorage.setItem('cuanrapi_book_tab', bookkeepingTab);
    } catch {
      // Ignore storage error
    }
  }, [bookkeepingTab]);

  // Persist user's transactions & adjustments locally per account so data stays visible on device
  useEffect(() => {
    if (!user?.id) return;
    try {
      localStorage.setItem(`cuanrapi_tx_cache_${user.id}`, JSON.stringify(transactions));
    } catch {
      // Ignore storage error
    }
  }, [user?.id, transactions]);

  useEffect(() => {
    if (!user?.id) return;
    try {
      localStorage.setItem(`cuanrapi_adj_cache_${user.id}`, JSON.stringify(adjustments));
    } catch {
      // Ignore storage error
    }
  }, [user?.id, adjustments]);

  const applyUserProfile = (nextUser: UserProfile | null, nextToken?: string) => {
    setUser((prev) => {
      if (nextUser && prev && prev.id === nextUser.id) {
        const prevAct = prev.planActivatedAt ? Date.parse(prev.planActivatedAt) : 0;
        const nextAct = nextUser.planActivatedAt ? Date.parse(nextUser.planActivatedAt) : 0;
        if (prevAct > nextAct) {
          const merged = {
            ...nextUser,
            plan: prev.plan,
            paymentStatus: prev.paymentStatus,
            paymentMethod: prev.paymentMethod ?? nextUser.paymentMethod,
            planActivatedAt: prev.planActivatedAt,
            lastPaymentAmount: prev.lastPaymentAmount ?? nextUser.lastPaymentAmount,
            lastPaymentReceiptId: prev.lastPaymentReceiptId ?? nextUser.lastPaymentReceiptId,
          };
          try {
            localStorage.setItem('cuanrapi_user', JSON.stringify(merged));
          } catch {
            // Ignore storage error
          }
          return merged;
        }
      }
      try {
        if (nextUser) {
          localStorage.setItem('cuanrapi_user', JSON.stringify(nextUser));
        } else {
          localStorage.removeItem('cuanrapi_user');
        }
      } catch {
        // Ignore storage error
      }
      return nextUser;
    });
    if (nextUser) {
      setSessionNeedsReconnect(false);
      setSessionReconnectReason('');
    }
    try {
      if (nextToken) {
        localStorage.setItem('cuanrapi_token', nextToken);
        setToken(nextToken);
      }
    } catch {
      // Ignore storage error
    }
  };

  const refreshActiveProfile = async (overrideToken?: string): Promise<UserProfile | null> => {
    let activeToken = (overrideToken || token || '').trim();
    if (!activeToken) {
      try {
        activeToken = (localStorage.getItem('cuanrapi_token') || '').trim();
      } catch {
        activeToken = '';
      }
    }
    if (!activeToken) return null;
    setReconnectingSession(true);
    try {
      const res = await fetch('/api/auth/me', {
        headers: { Authorization: `Bearer ${activeToken}` },
        cache: 'no-store',
      });
      if (res.status === 401) {
        const errData = await res.json().catch(() => ({}));
        const codeTag = typeof errData?.code === 'string' && errData.code ? ` [${errData.code}]` : '';
        // Never auto-logout: keep account saved on device and surface a reconnect notice
        setSessionNeedsReconnect(true);
        setSessionReconnectReason(`${errData?.error || 'Sesi perlu disinkronkan ulang.'}${codeTag}`);
        return null;
      }
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (data?.user) {
        applyUserProfile(data.user as UserProfile);
        setSessionNeedsReconnect(false);
        setSessionReconnectReason('');
        return data.user as UserProfile;
      }
      return null;
    } catch {
      return null;
    } finally {
      setReconnectingSession(false);
    }
  };

  // Global cross-device WebSocket sync for logged-in users across all tabs & devices
  useGlobalSync({
    token,
    onUserUpdated: (syncedUser) => applyUserProfile(syncedUser),
    onFullTransactionsSync: (syncedTxs) => setTransactions(sortTransactionsNewest(syncedTxs)),
    onTransactionCreated: (newTx) => {
      setTransactions((prev) =>
        prev.some((x) => x.id === newTx.id) ? prev : sortTransactionsNewest([newTx, ...prev])
      );
    },
    onTransactionUpdated: (updatedTx) => {
      setTransactions((prev) =>
        sortTransactionsNewest(prev.map((x) => (x.id === updatedTx.id ? updatedTx : x)))
      );
    },
    onTransactionDeleted: (deletedId) => {
      setTransactions((prev) => prev.filter((x) => x.id !== deletedId));
    },
    onAdjustmentsUpdated: (syncedAdj) => setAdjustments(syncedAdj),
    onAppointmentEvent: (updatedApp) => {
      if (updatedApp.status === 'confirmed' || updatedApp.status === 'rejected') {
        setGlobalAccAlert(updatedApp);
      }
    },
    onSessionInvalid: () => {
      // Never automatically log out or wipe device storage — only explicit Logout clears the account
      setSessionNeedsReconnect(true);
    },
  });

  // Restore session and load transactions & adjustments (NEVER auto-logout on error/401)
  useEffect(() => {
    if (!token) {
      setAuthLoading(false);
      return;
    }
    let cancelled = false;
    setAuthLoading(true);

    fetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    })
      .then(async (res) => {
        if (res.status === 401) {
          const errData = await res.json().catch(() => ({}));
          const codeTag =
            typeof errData?.code === 'string' && errData.code ? ` [${errData.code}]` : '';
          throw new Error(
            `unauthorized:${errData?.error || 'Sesi perlu disinkronkan ulang.'}${codeTag}`
          );
        }
        if (!res.ok) {
          return null;
        }
        return res.json().catch(() => null);
      })
      .then((data) => {
        if (cancelled || !data?.user) return;
        setSessionNeedsReconnect(false);
        setSessionReconnectReason('');
        applyUserProfile(data.user as UserProfile);
        return Promise.all([
          fetch('/api/transactions', {
            headers: { Authorization: `Bearer ${token}` },
            cache: 'no-store',
          })
            .then((r) => (r.ok ? r.json().catch(() => null) : null))
            .catch(() => null),
          fetch('/api/bookkeeping/adjustments', {
            headers: { Authorization: `Bearer ${token}` },
            cache: 'no-store',
          })
            .then((r) => (r.ok ? r.json().catch(() => null) : null))
            .catch(() => null),
        ]).then(([txData, adjData]) => {
          if (cancelled) return;
          if (Array.isArray(txData?.transactions)) {
            setTransactions(sortTransactionsNewest(txData.transactions));
          }
          if (adjData?.adjustments) {
            setAdjustments(adjData.adjustments);
          }
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof Error && err.message.startsWith('unauthorized:')) {
          // Keep saved account & cached data on device until user clicks Logout
          setSessionNeedsReconnect(true);
          setSessionReconnectReason(err.message.slice('unauthorized:'.length));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAuthLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  // Restore dedicated Founder session if saved (NEVER auto-logout on transient error/401)
  useEffect(() => {
    let savedFounderToken: string | null = null;
    try {
      savedFounderToken = localStorage.getItem('cuanrapi_founder_token');
    } catch {
      savedFounderToken = null;
    }
    if (!savedFounderToken) return;

    fetch('/api/founder/me', {
      headers: { Authorization: `Bearer ${savedFounderToken}` },
      cache: 'no-store',
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.founderName) {
          const nextSession: FounderSession = {
            token: savedFounderToken as string,
            founderName: data.founderName,
            roleTitle: data.roleTitle,
          };
          setFounderSession(nextSession);
          setFoundersInitialTab('console');
          try {
            localStorage.setItem('cuanrapi_founder_session', JSON.stringify(nextSession));
          } catch {
            // Ignore
          }
        }
      })
      .catch(() => {
        // Keep Founder session stored on device until user explicitly clicks Keluar Founder
      });
  }, []);

  const handleAuthenticated = (
    newToken: string,
    profile: UserProfile,
    isNewRegistration?: boolean
  ) => {
    if (user?.id && user.id !== profile.id) {
      setTransactions([]);
      setAdjustments({ depreciation: 0, accruedExpense: 0 });
    }
    setSessionNeedsReconnect(false);
    applyUserProfile(profile, newToken);
    setBookkeepingTab('overview');
    setActivePage('bookkeeping');
    if (isNewRegistration || !profile.hasCompletedTour) {
      setShowTour(true);
    }
  };

  const handleLogout = async () => {
    const previousUserId = user?.id;
    setProfileMenuOpen(false);
    setMobileMenuOpen(false);
    setSessionNeedsReconnect(false);
    if (token) {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    setToken(null);
    applyUserProfile(null);
    setTransactions([]);
    setAdjustments({ depreciation: 0, accruedExpense: 0 });
    try {
      localStorage.removeItem('cuanrapi_token');
      if (previousUserId) {
        localStorage.removeItem(`cuanrapi_tx_cache_${previousUserId}`);
        localStorage.removeItem(`cuanrapi_adj_cache_${previousUserId}`);
      }
    } catch {
      // Ignore
    }
    setActivePage('home');
  };

  const handleFounderAuthenticated = (session: FounderSession) => {
    setFounderSession(session);
    setFoundersInitialTab('console');
    try {
      localStorage.setItem('cuanrapi_founder_token', session.token);
      localStorage.setItem('cuanrapi_founder_session', JSON.stringify(session));
    } catch {
      // Ignore
    }
    setActivePage('founders');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleFounderLogout = async () => {
    if (founderSession?.token) {
      await fetch('/api/founder/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${founderSession.token}` },
      }).catch(() => {});
    }
    setFounderSession(null);
    setFoundersInitialTab('profile');
    try {
      localStorage.removeItem('cuanrapi_founder_token');
      localStorage.removeItem('cuanrapi_founder_session');
    } catch {
      // Ignore
    }
  };

  const handleCloseTour = async () => {
    setShowTour(false);
    if (token && user && !user.hasCompletedTour) {
      try {
        const res = await fetch('/api/auth/tour-complete', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (res.ok && data.user) applyUserProfile(data.user as UserProfile);
      } catch {
        // Ignore
      }
    }
  };

  const navigate = (page: ActivePage) => {
    setActivePage(page);
    setModulesMenuOpen(false);
    setProfileMenuOpen(false);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const openFinancialReport = (tab: BookTab) => {
    setBookkeepingTab(tab);
    navigate('bookkeeping');
  };

  return (
    <div className="min-h-screen overflow-x-clip bg-gradient-to-b from-[#cfe0ff] via-[#dceaff] to-[#c4daff] dark:from-[#00072d] dark:via-[#020c3b] dark:to-[#00072d] text-[#00072d] dark:text-[#eef3ff] transition-colors duration-200 flex flex-col">
      {/* Unified Single-Row Brand Header aligned with Masuk/Daftar & User Profile Dropdown */}
      <header className="sticky top-0 z-40 border-b border-white/15 bg-[#120D54]/95 dark:bg-[#00072d]/95 text-white backdrop-blur-md no-print">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 sm:gap-4 px-3 sm:px-6 py-3 sm:py-3.5">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => navigate('home')}
            className="inline-flex items-center gap-1.5 sm:gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <CuanRapiLogoMark className="h-6 w-6 sm:h-7 sm:w-7" />
            <CuanRapiWordmark className="text-lg sm:text-2xl" />
          </button>

          {/* Zone 2: Primary Nav Menus aligned on the top row */}
          <nav className="hidden lg:flex items-center gap-5 text-sm font-medium text-white/90">
            <button
              type="button"
              onClick={() => navigate('home')}
              className={`hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activePage === 'home' ? 'text-white font-bold underline' : ''
              }`}
            >
              {t.nav.home}
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setModulesMenuOpen((o) => !o);
                  setProfileMenuOpen(false);
                }}
                className={`inline-flex items-center gap-1 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activePage === 'modules' ? 'text-white font-bold underline underline-offset-4' : ''
                }`}
              >
                <span>{t.nav.modules}</span>
                <ChevronDown className="h-3.5 w-3.5" />
              </button>

              {modulesMenuOpen && (
                <div className="absolute left-0 top-full mt-3 w-[min(calc(100vw-2rem),20rem)] max-h-96 overflow-y-auto rounded-xl border border-[#123499]/30 dark:border-white/15 bg-[#eaf1ff] dark:bg-[#051650] p-2 shadow-xl z-50">
                  {BUSINESS_MODULES.map((mod) => {
                    const modTitle =
                      language === 'en'
                        ? mod.enContent.title
                        : language === 'zh'
                        ? mod.zhContent.title
                        : mod.idContent.title;
                    return (
                      <button
                        key={mod.id}
                        type="button"
                        onClick={() => {
                          setSelectedModuleId(mod.id);
                          navigate('modules');
                        }}
                        className="w-full text-left rounded-lg px-3 py-2 text-xs font-medium text-[#00072d] dark:text-white hover:bg-[#cfe0ff] dark:hover:bg-[#123499] transition-colors cursor-pointer"
                      >
                        {String(mod.number).padStart(2, '0')}. {modTitle}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => navigate('aistudio')}
              className={`hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activePage === 'aistudio' ? 'text-white font-bold underline' : ''
              }`}
            >
              {t.nav.aiStudio}
            </button>

            <button
              type="button"
              onClick={() => openFinancialReport('overview')}
              className={`hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activePage === 'bookkeeping' ? 'text-white font-bold underline' : ''
              }`}
            >
              {t.nav.bookkeeping}
            </button>

            <button
              type="button"
              onClick={() => navigate('packages')}
              className={`hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activePage === 'packages' ? 'text-white font-bold underline' : ''
              }`}
            >
              {t.nav.packages}
            </button>

            <button
              type="button"
              onClick={() => navigate('founders')}
              className={`hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activePage === 'founders' ? 'text-white font-bold underline' : ''
              }`}
            >
              {t.nav.founders}
            </button>
          </nav>

          {/* Zone 3: Language, Theme, Tour, Profile Dropdown & Masuk/Daftar aligned in one row */}
          <div className="flex items-center gap-2 shrink-0">
            {user && (
              <button
                type="button"
                onClick={() => setShowTour(true)}
                title={t.tour.replayTour}
                aria-label={t.tour.replayTour}
                className="hidden sm:inline-flex items-center justify-center rounded-lg border border-white/25 bg-white/10 hover:bg-white/20 p-2 text-white cursor-pointer"
              >
                <Compass className="h-4 w-4" />
              </button>
            )}

            {/* Trilingual Switcher */}
            <div className="hidden sm:flex items-center gap-0.5 rounded-lg border border-white/25 bg-[#0a2472]/70 p-0.5">
              <Globe className="ml-1.5 mr-0.5 h-3.5 w-3.5 text-white/80" />
              {(['id', 'en', 'zh'] as Language[]).map((lang) => (
                <button
                  key={lang}
                  type="button"
                  onClick={() => setLanguage(lang)}
                  className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                    language === lang
                      ? 'bg-white text-[#0a2472]'
                      : 'text-white/80 hover:text-white'
                  }`}
                >
                  {lang === 'id' ? 'ID' : lang === 'en' ? 'EN' : '中文'}
                </button>
              ))}
            </div>

            {/* Light / Dark Mode Switch */}
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              title={darkMode ? t.nav.lightMode : t.nav.darkMode}
              aria-label={darkMode ? t.nav.lightMode : t.nav.darkMode}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-white/25 bg-white/10 hover:bg-white/20 px-2.5 py-1.5 text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
            >
              {darkMode ? (
                <Sun className="h-3.5 w-3.5 text-amber-300" />
              ) : (
                <Moon className="h-3.5 w-3.5 text-white" />
              )}
              <span className="hidden xl:inline">
                {darkMode ? t.nav.lightMode : t.nav.darkMode}
              </span>
            </button>

            {/* Coin Cursor Toggle (Desktop) */}
            <button
              type="button"
              onClick={() => setCoinCursorEnabled((c) => !c)}
              aria-pressed={coinCursorEnabled}
              title={t.nav.coinCursorTitle}
              aria-label={coinCursorEnabled ? t.nav.coinCursorOn : t.nav.coinCursorOff}
              className={`hidden md:inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                coinCursorEnabled
                  ? 'border-[#FFC700]/65 bg-[#FFC700]/20 text-[#FFC700] hover:bg-[#FFC700]/30'
                  : 'border-white/25 bg-white/10 text-white/75 hover:bg-white/20'
              }`}
            >
              <Coins className="h-3.5 w-3.5" />
            </button>

            {founderSession && (
              <button
                type="button"
                onClick={() => {
                  setFoundersInitialTab('console');
                  navigate('founders');
                }}
                className="rounded-xl bg-[#5eaf73] hover:bg-[#4e9961] px-3.5 py-2 text-xs font-bold text-[#00072d] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {t.nav.founderPortalBtn}
              </button>
            )}

            {/* User Profile Dropdown (Biodata + Financial Reports + Logout) */}
            {user ? (
              <>
              <div ref={profileMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setProfileMenuOpen((o) => !o);
                    setModulesMenuOpen(false);
                  }}
                  aria-expanded={profileMenuOpen}
                  className="inline-flex items-center gap-2 rounded-xl border border-[#FFC700]/45 bg-white/15 hover:bg-white/25 px-3 py-1.5 text-xs font-bold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-[#FFC700] text-[#120D54] font-bold">
                    <User className="h-3.5 w-3.5" />
                  </span>
                  <span className="hidden md:inline max-w-[130px] truncate">{user.companyName}</span>
                  <span className="rounded-md bg-[#5eaf73] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#00072d]">
                    {user.plan}
                  </span>
                  <span className="md:hidden sr-only">{t.nav.profileMenu}</span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform ${profileMenuOpen ? 'rotate-180' : ''}`}
                  />
                </button>

                {profileMenuOpen && (
                  <div className="absolute right-0 top-full mt-3 w-[min(calc(100vw-1.5rem),22rem)] sm:w-96 rounded-2xl border border-[#123499]/30 dark:border-white/15 bg-[#eaf1ff] dark:bg-[#051650] text-[#00072d] dark:text-white shadow-2xl overflow-hidden z-50">
                    {/* User Identity Banner */}
                    <div className="bg-gradient-to-r from-[#120D54] to-[#0a2472] p-4 text-white flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-display text-sm font-bold truncate">{user.companyName}</p>
                        <p className="text-xs text-white/80 truncate">{user.ownerName}</p>
                      </div>
                      <span className="rounded-lg bg-[#5eaf73] px-2.5 py-1 text-[10px] font-bold uppercase text-[#00072d] shrink-0">
                        {user.plan}
                      </span>
                    </div>

                    {/* Biodata Pemilik & UMKM */}
                    <div className="p-4 border-b border-[#0a2472]/10 dark:border-white/10 space-y-2">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-[#123499] dark:text-[#5eaf73]">
                        {t.nav.profileBiodata}
                      </p>
                      <dl className="grid grid-cols-3 gap-x-2 gap-y-1.5 text-xs">
                        <dt className="text-[#051650]/70 dark:text-[#eef3ff]/65">{t.nav.biodataOwner}</dt>
                        <dd className="col-span-2 font-semibold truncate">{user.ownerName}</dd>

                        <dt className="text-[#051650]/70 dark:text-[#eef3ff]/65">{t.nav.biodataCompany}</dt>
                        <dd className="col-span-2 font-semibold truncate">{user.companyName}</dd>

                        <dt className="text-[#051650]/70 dark:text-[#eef3ff]/65">{t.nav.biodataType}</dt>
                        <dd className="col-span-2 truncate">{user.businessType}</dd>

                        <dt className="text-[#051650]/70 dark:text-[#eef3ff]/65">{t.nav.biodataEmail}</dt>
                        <dd className="col-span-2 truncate">{user.email}</dd>

                        <dt className="text-[#051650]/70 dark:text-[#eef3ff]/65">{t.nav.biodataPhone}</dt>
                        <dd className="col-span-2 font-mono-num truncate">{user.personalPhone}</dd>

                        {user.officePhone && (
                          <>
                            <dt className="text-[#051650]/70 dark:text-[#eef3ff]/65">{t.nav.biodataOffice}</dt>
                            <dd className="col-span-2 font-mono-num truncate">{user.officePhone}</dd>
                          </>
                        )}

                        <dt className="text-[#051650]/70 dark:text-[#eef3ff]/65">{t.nav.biodataAddress}</dt>
                        <dd className="col-span-2 line-clamp-2 text-[11px]">{user.address}</dd>

                        <dt className="text-[#051650]/70 dark:text-[#eef3ff]/65">Paket Aktif</dt>
                        <dd className="col-span-2 font-bold uppercase text-[#0a2472] dark:text-[#5eaf73]">
                          {user.plan}{' '}
                          <span className="font-normal normal-case text-[#051650]/70 dark:text-[#eef3ff]/70">
                            ({user.paymentStatus === 'active' ? 'Aktif Berbayar' : 'Trial'})
                          </span>
                        </dd>

                        {user.planActivatedAt && (
                          <>
                            <dt className="text-[#051650]/70 dark:text-[#eef3ff]/65">Aktif Sejak</dt>
                            <dd className="col-span-2 font-mono-num text-[11px]">
                              {new Date(user.planActivatedAt).toLocaleString('id-ID', {
                                day: '2-digit',
                                month: 'short',
                                year: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </dd>
                          </>
                        )}
                      </dl>
                    </div>

                    {/* Quick Links to Financial Reports */}
                    <div className="p-3 border-b border-[#0a2472]/10 dark:border-white/10 space-y-1">
                      <p className="px-2 pb-1 text-[11px] font-bold uppercase tracking-wider text-[#123499] dark:text-[#5eaf73]">
                        {t.nav.profileReports}
                      </p>
                      {(
                        [
                          ['overview', t.nav.reportOverview],
                          ['incomeStatement', t.nav.reportIncome],
                          ['balanceSheet', t.nav.reportBalance],
                          ['journal', t.nav.reportJournal],
                        ] as [BookTab, string][]
                      ).map(([tabKey, label]) => (
                        <button
                          key={tabKey}
                          type="button"
                          onClick={() => openFinancialReport(tabKey)}
                          className="w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs font-semibold text-[#00072d] dark:text-white hover:bg-[#cfe0ff] dark:hover:bg-[#123499] transition-colors cursor-pointer text-left"
                        >
                          <span className="inline-flex items-center gap-2">
                            {tabKey === 'incomeStatement' ? (
                              <TrendingUp className="h-3.5 w-3.5 text-[#5eaf73]" />
                            ) : (
                              <FileSpreadsheet className="h-3.5 w-3.5 text-[#123499] dark:text-[#93c5fd]" />
                            )}
                            <span>{label}</span>
                          </span>
                        </button>
                      ))}
                    </div>

                    {/* Logout */}
                    <div className="p-3 bg-[#dbe7ff]/60 dark:bg-[#00072d]/45 space-y-2">
                      <p className="text-[11px] text-center text-[#051650]/75 dark:text-[#eef3ff]/70">
                        Akun tersimpan di perangkat ini hingga Anda klik {t.nav.logout}.
                      </p>
                      <button
                        type="button"
                        onClick={handleLogout}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 hover:bg-red-700 py-2 text-xs font-bold text-white transition-colors cursor-pointer"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        <span>{t.nav.logout}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={handleLogout}
                title={t.nav.logout}
                aria-label={t.nav.logout}
                className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-red-400/50 bg-red-500/15 hover:bg-red-600 px-2.5 py-2 text-xs font-bold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">{t.nav.logout}</span>
              </button>
            </>
            ) : (
              <button
                type="button"
                onClick={() => navigate('auth')}
                className="rounded-xl bg-white hover:bg-[#dbe7ff] px-2.5 sm:px-4 py-1.5 sm:py-2 text-[11px] sm:text-xs font-bold text-[#0a2472] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {t.nav.loginRegister}
              </button>
            )}

            <button
              type="button"
              onClick={() => setMobileMenuOpen((o) => !o)}
              aria-label="Toggle Menu"
              className="lg:hidden rounded-lg p-2 text-white hover:bg-white/15 cursor-pointer"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden border-t border-white/15 bg-[#0a2472] dark:bg-[#051650] px-4 py-3 space-y-2">
            {(
              [
                ['home', t.nav.home],
                ['modules', t.nav.modules],
                ['aistudio', t.nav.aiStudio],
                ['bookkeeping', t.nav.bookkeeping],
                ['packages', t.nav.packages],
                ['founders', t.nav.founders],
              ] as [ActivePage, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => navigate(key)}
                className="block w-full text-left rounded-lg px-3 py-2.5 text-sm font-medium text-white hover:bg-[#123499]"
              >
                {label}
              </button>
            ))}

            {user && (
              <div className="rounded-xl bg-white/10 p-3 space-y-2 text-xs text-white">
                <p className="font-bold text-[#FFC700]">
                  {user.companyName} · {user.ownerName}
                </p>
                <p className="text-white/80">
                  {user.businessType} · {user.email}
                </p>
                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => openFinancialReport('incomeStatement')}
                    className="rounded-lg bg-white/15 px-2.5 py-1.5 text-left font-semibold hover:bg-white/25"
                  >
                    {t.nav.reportIncome}
                  </button>
                  <button
                    type="button"
                    onClick={() => openFinancialReport('balanceSheet')}
                    className="rounded-lg bg-white/15 px-2.5 py-1.5 text-left font-semibold hover:bg-white/25"
                  >
                    {t.nav.reportBalance}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="mt-1 w-full inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 hover:bg-red-700 py-2 text-xs font-bold text-white transition-colors cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{t.nav.logout}</span>
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/15">
              <div className="flex items-center gap-1">
                {(['id', 'en', 'zh'] as Language[]).map((lang) => (
                  <button
                    key={lang}
                    type="button"
                    onClick={() => setLanguage(lang)}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                      language === lang ? 'bg-white text-[#0a2472]' : 'bg-white/10 text-white'
                    }`}
                  >
                    {lang === 'id' ? 'ID' : lang === 'en' ? 'EN' : '中文'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-semibold text-white"
              >
                {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                <span>{darkMode ? t.nav.lightMode : t.nav.darkMode}</span>
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Non-destructive reconnect banner when server session needs resync (NEVER auto-logs out) */}
      {user && sessionNeedsReconnect && (
        <div className="no-print border-b border-amber-500/40 bg-amber-100/90 dark:bg-amber-950/60 px-4 py-2.5">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 text-xs font-semibold text-amber-950 dark:text-amber-100">
            <span>
              Akun <strong>{user.companyName}</strong> tetap tersimpan di perangkat ini, namun sinkronisasi sesi ke server perlu diperbarui.
              {sessionReconnectReason ? ` (${sessionReconnectReason})` : ''}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={reconnectingSession}
                onClick={() => void refreshActiveProfile()}
                className="rounded-lg border border-amber-700/30 dark:border-amber-300/30 bg-white/80 dark:bg-amber-900/50 px-3 py-1 cursor-pointer disabled:opacity-60"
              >
                {reconnectingSession ? 'Menyinkronkan...' : 'Coba Sinkron Ulang'}
              </button>
              <button
                type="button"
                onClick={() => navigate('auth')}
                className="rounded-lg bg-[#0a2472] px-3 py-1 text-white cursor-pointer"
              >
                Masuk Ulang
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="rounded-lg bg-red-600 hover:bg-red-700 px-3 py-1 text-white cursor-pointer"
              >
                {t.nav.logout}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Global Cross-Device Founder ACC Live Notification Banner */}
      {globalAccAlert && (
        <div className="no-print border-b border-[#5eaf73]/40 bg-[#5eaf73]/20 dark:bg-[#051650] px-4 py-2.5">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 text-xs font-semibold text-[#00072d] dark:text-white">
            <div className="flex items-center gap-2">
              <BellRing className="h-4 w-4 text-[#2d7a47] dark:text-[#5eaf73] shrink-0" />
              <span>
                {globalAccAlert.status === 'confirmed'
                  ? `Janji temu "${globalAccAlert.topic}" (${globalAccAlert.date} ${globalAccAlert.time}) telah DI-ACC oleh ${globalAccAlert.consultantName}.`
                  : `Pengajuan janji temu "${globalAccAlert.topic}" ditolak oleh Founder.`}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {globalAccAlert.status === 'confirmed' && activePage !== 'packages' && (
                <button
                  type="button"
                  onClick={() => {
                    navigate('packages');
                    setGlobalAccAlert(null);
                  }}
                  className="rounded-lg bg-[#0a2472] px-3 py-1 text-white cursor-pointer"
                >
                  {t.nav.packages}
                </button>
              )}
              <button
                type="button"
                onClick={() => setGlobalAccAlert(null)}
                className="rounded-lg border border-[#0a2472]/25 dark:border-white/20 px-2.5 py-1 cursor-pointer"
              >
                ×
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Container */}
      <main className="mx-auto w-full max-w-7xl min-w-0 flex-1 px-3 sm:px-6 pt-6 sm:pt-8">
        <ErrorBoundary>
          {activePage === 'home' && (
            <LandingHero
              t={t}
              isLoggedIn={Boolean(user)}
              onStartBookkeeping={() => navigate(user ? 'bookkeeping' : 'auth')}
              onOpenModules={() => navigate('modules')}
              onOpenAiStudio={() => navigate('aistudio')}
            />
          )}

          {activePage === 'modules' && (
            <BusinessModulesView
              language={language}
              t={t}
              selectedModuleId={selectedModuleId}
              onSelectModule={setSelectedModuleId}
            />
          )}

          {activePage === 'aistudio' && <AiStudyStudioView language={language} t={t} />}

          {activePage === 'bookkeeping' && (
            <BookkeepingView
              language={language}
              t={t}
              user={user}
              token={token}
              authLoading={authLoading}
              transactions={transactions}
              adjustments={adjustments}
              initialTab={bookkeepingTab}
              onTabChange={setBookkeepingTab}
              onTransactionAdded={(tx) =>
                setTransactions((prev) =>
                  prev.some((item) => item.id === tx.id)
                    ? prev
                    : sortTransactionsNewest([tx, ...prev])
                )
              }
              onTransactionUpdated={(tx) =>
                setTransactions((prev) =>
                  sortTransactionsNewest(prev.map((item) => (item.id === tx.id ? tx : item)))
                )
              }
              onTransactionDeleted={(id) =>
                setTransactions((prev) => prev.filter((item) => item.id !== id))
              }
              onAdjustmentsUpdated={setAdjustments}
              onGoToAuth={() => navigate('auth')}
            />
          )}

          {activePage === 'packages' && (
            <PackagesAndConsultationView
              t={t}
              user={user}
              token={token}
              transactions={transactions}
              onUserUpdated={applyUserProfile}
              onRefreshProfile={refreshActiveProfile}
              onGoToAuth={() => navigate('auth')}
            />
          )}

          {activePage === 'founders' && (
            <FoundersView
              t={t}
              founderSession={founderSession}
              initialTab={foundersInitialTab}
              onFounderAuthenticated={handleFounderAuthenticated}
              onFounderLogout={handleFounderLogout}
            />
          )}

          {activePage === 'auth' && (
            <AuthView
              t={t}
              onAuthenticated={handleAuthenticated}
              onFounderAuthenticated={handleFounderAuthenticated}
            />
          )}
        </ErrorBoundary>
      </main>

      {/* Quiet Footer */}
      <footer className="no-print border-t border-[#123499]/20 dark:border-white/10 bg-[#bed4ff]/80 dark:bg-[#00072d] py-6">
        <div className="mx-auto flex max-w-7xl flex-col sm:flex-row items-center justify-between gap-4 px-4 sm:px-6 text-xs text-[#051650]/85 dark:text-[#eef3ff]/70">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#120D54] px-2.5 py-1 shadow-xs">
              <CuanRapiLogoMark className="h-4 w-4" />
              <CuanRapiWordmark className="text-sm" />
            </span>
            <span aria-hidden="true">·</span>
            <span>{t.hero.subtitle}</span>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <button type="button" onClick={() => navigate('modules')} className="hover:underline cursor-pointer">
              {t.nav.modules}
            </button>
            <button type="button" onClick={() => navigate('founders')} className="hover:underline cursor-pointer">
              {t.nav.founders}
            </button>
            <button type="button" onClick={() => navigate('packages')} className="hover:underline cursor-pointer">
              {t.nav.packages}
            </button>
          </div>
        </div>
      </footer>

      {/* New-User Feature Onboarding Tour */}
      {showTour && (
        <OnboardingTourModal
          t={t}
          onClose={handleCloseTour}
        />
      )}

      {/* Global Floating WhatsApp Chat Widget */}
      <FloatingWhatsAppWidget language={language} />

      {/* Custom Gold Coin Cursor & Navbar Burst Overlay */}
      <CoinCursorOverlay enabled={coinCursorEnabled} />
    </div>
  );
}

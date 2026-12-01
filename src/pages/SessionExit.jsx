import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useUserMode } from '../context/UserModeContext';

export default function SessionExit() {
    const { user, logout, loading } = useAuth();
    const { clearMode } = useUserMode();
    const { t } = useTranslation();
    const navigate = useNavigate();
    if (loading) return null;
    return (
        <main className="luma-session">
            <section>
                <LogOut aria-hidden="true" size={30} />
                <h1>{t(user ? 'common.logOut' : 'luma.signedOut')}</h1>
                {user ? (
                    <>
                        <button
                            className="btn btn-primary"
                            onClick={() => {
                                logout();
                                clearMode();
                            }}
                        >
                            {t('common.logOut')}
                        </button>
                        <button className="btn" onClick={() => navigate(-1)}>
                            {t('common.cancel')}
                        </button>
                    </>
                ) : (
                    <>
                        <Link className="btn btn-primary" to="/login" replace>
                            {t('common.logIn')}
                        </Link>
                        <Link className="btn" to="/events" replace>
                            {t('nav.events')}
                        </Link>
                    </>
                )}
            </section>
        </main>
    );
}

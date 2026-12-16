import { useEffect, useState } from 'preact/hooks';
import { validateSession } from '../utils/auth-utils.js';

export function useSessionRole() {
  const [session, setSession] = useState(null);
  useEffect(() => {
    let active = true;
    validateSession().then(result => {
      if (active) setSession(result.valid ? result : {});
    }).catch(error => {
      console.error('Error fetching user role:', error);
      if (active) setSession({});
    });
    return () => { active = false; };
  }, []);
  return {
    roleLoading: session === null,
    userRole: session?.role || '',
    isDemoMode: session?.demo_mode === true,
  };
}

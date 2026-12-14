const isLocalHost = () =>
    typeof window !== 'undefined' &&
    ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);

export const getCrmUrl = () => {
    const envUrl = import.meta.env.VITE_CRM_URL;
    if (envUrl) return envUrl.replace(/\/$/, '');
    return isLocalHost() ? 'http://localhost:5173' : 'https://crm.pydah.edu.in';
};

export const getCrmApiUrl = () => {
    const envUrl = import.meta.env.VITE_CRM_API_URL;
    if (envUrl) return envUrl.replace(/\/$/, '');
    return isLocalHost() ? 'http://localhost:8000' : 'https://crm.pydah.edu.in';
};

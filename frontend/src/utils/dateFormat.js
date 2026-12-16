/**
 * Parse Date, timestamp, ISO string, or MySQL datetime string safely.
 * @param {Date|string|number|null|undefined} value
 * @returns {Date|null}
 */
export const parseDate = (value) => {
    if (value == null || value === '') return null;
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value;
    }
    let normalized = value;
    if (typeof normalized === 'string') {
        normalized = normalized.trim();
        if (!normalized) return null;
        if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(normalized)) {
            normalized = normalized.replace(' ', 'T').replace(/\.\d+$/, '');
        }
    }
    const parsed = new Date(normalized);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
};

/**
 * Format a date consistently as DD/MM/YYYY.
 * @param {Date|string|number|null|undefined} value
 * @param {string} [fallback='']
 * @returns {string}
 */
export const formatDate = (value, fallback = '') => {
    const date = parseDate(value);
    if (!date) return fallback;
    const day = String(date.getDate()).padStart(2, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const year = String(date.getFullYear());
    return `${day}/${month}/${year}`;
};

/**
 * Format a date and time with DD/MM/YYYY first (DD/MM/YYYY, HH:MM AM/PM).
 * @param {Date|string|number|null|undefined} value
 * @param {string} [fallback='']
 * @returns {string}
 */
export const formatDateTime = (value, fallback = '') => {
    const date = parseDate(value);
    if (!date) return fallback;
    const hours24 = date.getHours();
    const period = hours24 >= 12 ? 'PM' : 'AM';
    const hours12 = String(hours24 % 12 || 12).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${formatDate(date)}, ${hours12}:${minutes} ${period}`;
};

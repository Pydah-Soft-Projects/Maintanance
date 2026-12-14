const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { masterPool } = require('../config/database');
const { authenticateHRMSUser } = require('../utils/hrmsAuth');
const { verifySsoToken, resolveUserFromSsoPayload } = require('../utils/hrmsSso');
const { mergePermissions } = require('../utils/permissions');

const SUPER_ADMIN_PERMISSIONS = {
    ticket_dashboard: { read: true },
    ticket_management: { read: true, write: true, update: true, delete: true },
    category_management: { read: true, write: true, update: true, delete: true },
    employee_management: { read: true, write: true, update: true, delete: true }
};

const parseJson = (value, fallback = {}) => {
    if (!value) return fallback;
    if (typeof value !== 'string') return value;
    try {
        return JSON.parse(value);
    } catch (error) {
        console.error('Failed to parse stored permissions:', error.message);
        return fallback;
    }
};

const buildUserResponse = (row) => ({
    id: row.id,
    name: row.name,
    username: row.username,
    email: row.email,
    phone: row.phone,
    role: row.role,
    collegeId: row.college_id,
    permissions: row.role === 'super_admin' ? SUPER_ADMIN_PERMISSIONS : parseJson(row.permissions),
    isActive: row.is_active,
    ...(row.hrms_id ? { hrmsId: row.hrms_id, is_hrms_user: true } : {})
});

const attachTicketAccess = async (payload) => {
    if (payload.role === 'super_admin') {
        return { ...payload, ticketAccess: 'manage', permissions: SUPER_ADMIN_PERMISSIONS };
    }
    if (payload.role === 'student') return { ...payload, ticketAccess: 'request' };
    if (!payload.id) return { ...payload, ticketAccess: payload.ticketAccess || 'request' };

    const [rows] = await masterPool.query(`
        SELECT u.is_ticket_employee, u.role_id, u.assigned_categories,
               u.assigned_subcategories, u.permissions AS user_permissions,
               r.role_name AS custom_role_name, r.permissions AS role_permissions
        FROM users u LEFT JOIN roles r ON r.id = u.role_id AND r.is_active = 1
        WHERE u.id = ? AND u.user_type IN ('staff', 'admin') LIMIT 1
    `, [payload.id]);

    if (rows.length) {
        const row = rows[0];
        const ticketPermissions = mergePermissions(row.role_permissions, row.user_permissions);
        const hasTicketPermissions = Object.keys(ticketPermissions).length > 0;
        if (row.is_ticket_employee || hasTicketPermissions) {
            return {
                ...payload,
                ticketAccess: 'manage',
                ticketRole: row.custom_role_name || payload.role,
                role: row.custom_role_name || payload.role,
                permissions: ticketPermissions,
                assignedCategories: parseJson(row.assigned_categories, []),
                assignedSubcategories: parseJson(row.assigned_subcategories, [])
            };
        }
    }
    return { ...payload, ticketAccess: 'request' };
};

const buildTokenPayload = (user) => ({
    id: user.id || null,
    role: user.role,
    username: user.username,
    name: user.name,
    email: user.email,
    ticketAccess: user.ticketAccess,
    ...(user.hrmsId ? { hrmsId: user.hrmsId, is_hrms_user: true } : {}),
    ...(user.is_crm_superadmin ? { is_crm_superadmin: true } : {}),
    ...(user.admission_number ? { admissionNumber: user.admission_number } : {})
});

const issueAuthResponse = async (res, payload) => {
    const user = await attachTicketAccess(payload);
    const token = jwt.sign(buildTokenPayload(user), process.env.JWT_SECRET || 'secret_key', { expiresIn: '24h' });
    return res.status(200).json({ success: true, message: 'Login successful', token, user });
};

exports.verifyToken = async (req, res) => {
    try {
        const authUser = req.user;
        if (!authUser) return res.status(401).json({ success: false, message: 'Invalid token' });

        if (!authUser.id && (authUser.role === 'super_admin' || authUser.is_crm_superadmin)) {
            return res.json({
                success: true,
                user: await attachTicketAccess({
                    id: null,
                    name: authUser.name || 'Super Admin',
                    username: authUser.username || 'superadmin',
                    email: authUser.email || null,
                    phone: authUser.phone || null,
                    role: 'super_admin',
                    permissions: SUPER_ADMIN_PERMISSIONS,
                    isActive: 1,
                    is_crm_superadmin: true,
                    ...(authUser.hrmsId ? { hrmsId: authUser.hrmsId, is_hrms_user: true } : {})
                })
            });
        }

        if (!authUser.id) {
            return res.status(403).json({ success: false, message: 'Account is not registered on this site' });
        }

        const [rows] = await masterPool.query(
            "SELECT * FROM users WHERE id = ? LIMIT 1",
            [authUser.id]
        );
        if (!rows.length) return res.status(404).json({ success: false, message: 'User not found' });
        if (!rows[0].is_active) return res.status(403).json({ success: false, message: 'Account deactivated' });
        return res.json({ success: true, user: await attachTicketAccess(buildUserResponse(rows[0])) });
    } catch (error) {
        console.error('Verify token error:', error);
        res.status(500).json({ success: false, message: 'Unable to verify token' });
    }
};

exports.refreshToken = async (req, res) => {
    try {
        const authHeader = req.headers.authorization;
        const incomingToken = (authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null) || req.body?.token;
        if (!incomingToken) {
            return res.status(401).json({ success: false, message: 'No token provided' });
        }

        const decoded = jwt.verify(incomingToken, process.env.JWT_SECRET || 'secret_key');
        if (!decoded.id && (decoded.role === 'super_admin' || decoded.is_crm_superadmin)) {
            return issueAuthResponse(res, {
                id: null,
                name: decoded.name || 'Super Admin',
                username: decoded.username || 'superadmin',
                email: decoded.email || null,
                phone: decoded.phone || null,
                role: 'super_admin',
                permissions: SUPER_ADMIN_PERMISSIONS,
                isActive: 1,
                is_crm_superadmin: true,
                ...(decoded.hrmsId ? { hrmsId: decoded.hrmsId, is_hrms_user: true } : {})
            });
        }

        if (!decoded.id) {
            return res.status(403).json({ success: false, message: 'Account is not registered on this site' });
        }

        const [rows] = await masterPool.query('SELECT * FROM users WHERE id = ? LIMIT 1', [decoded.id]);
        if (!rows.length) return res.status(404).json({ success: false, message: 'User not found' });
        if (!rows[0].is_active) return res.status(403).json({ success: false, message: 'Account deactivated' });
        return issueAuthResponse(res, buildUserResponse(rows[0]));
    } catch (error) {
        console.error('Refresh token error:', error.message);
        return res.status(401).json({ success: false, message: 'Invalid or expired token' });
    }
};

const findMaintenanceUserForCrm = async (crmData) => {
    const conditions = [];
    const params = [];

    if (crmData.userId && /^\d+$/.test(String(crmData.userId))) {
        conditions.push('id = ?');
        params.push(Number(crmData.userId));
    }

    const hrmsId = crmData.hrmsId || (/^[0-9a-fA-F]{24}$/.test(String(crmData.userId || '')) ? String(crmData.userId) : null);
    if (hrmsId) {
        conditions.push('hrms_id = ?');
        params.push(hrmsId);
    }

    if (crmData.email) {
        conditions.push('LOWER(email) = ?');
        params.push(String(crmData.email).trim().toLowerCase());
    }

    if (crmData.username) {
        conditions.push('LOWER(username) = ?');
        params.push(String(crmData.username).trim().toLowerCase());
    }

    if (crmData.employeeId) {
        conditions.push('LOWER(username) = ?');
        params.push(String(crmData.employeeId).trim().toLowerCase());
    }

    if (crmData.phone) {
        conditions.push('phone = ?');
        params.push(String(crmData.phone).trim());
    }

    if (!conditions.length) return null;

    const [rows] = await masterPool.query(
        `SELECT * FROM users WHERE (${conditions.join(' OR ')}) AND is_active = 1 LIMIT 1`,
        params
    );
    return rows.length ? rows[0] : null;
};

exports.ssoLogin = async (req, res) => {
    try {
        const encryptedToken = req.body?.token || req.body?.encryptedToken || req.query?.token;
        if (!encryptedToken) {
            return res.status(400).json({ success: false, message: 'SSO token is required' });
        }

        const crmAuthUrl = (process.env.CRM_AUTH_URL || 'https://crm.pydah.edu.in').replace(/\/$/, '');
        const verifyResponse = await fetch(`${crmAuthUrl}/api/auth/verify-token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ encryptedToken })
        });

        const verifyData = await verifyResponse.json().catch(() => null);
        if (!verifyResponse.ok || !verifyData?.success || !verifyData?.valid || !verifyData?.data) {
            return res.status(verifyResponse.status || 401).json({
                success: false,
                message: verifyData?.message || 'Invalid or expired CRM SSO token'
            });
        }

        const crmData = verifyData.data;
        const localUser = await findMaintenanceUserForCrm(crmData);
        if (localUser) {
            return issueAuthResponse(res, buildUserResponse(localUser));
        }

        const crmRole = String(crmData.role || '').toLowerCase().trim();
        const isSuperAdmin = crmData.isSuperAdmin === true || crmRole === 'super_admin' || crmRole === 'superadmin';
        if (isSuperAdmin) {
            const hrmsId = crmData.hrmsId || (/^[0-9a-fA-F]{24}$/.test(String(crmData.userId || '')) ? String(crmData.userId) : null);
            return issueAuthResponse(res, {
                id: null,
                name: crmData.name || crmData.full_name || 'Super Admin',
                username: crmData.username || crmData.email || 'superadmin',
                email: crmData.email || null,
                phone: crmData.phone || null,
                role: 'super_admin',
                permissions: SUPER_ADMIN_PERMISSIONS,
                isActive: 1,
                is_crm_superadmin: true,
                ...(hrmsId ? { hrmsId, is_hrms_user: true } : {})
            });
        }

        return res.status(403).json({
            success: false,
            message: 'Your account is not registered on this site. Please contact an administrator to grant access.'
        });
    } catch (error) {
        console.error('CRM SSO login error:', error);
        return res.status(500).json({
            success: false,
            message: error.message || 'CRM SSO authentication failed'
        });
    }
};

exports.unifiedLogin = async (req, res) => {
    try {
        const { username, password } = req.body;
        if (!username || !password) return res.status(400).json({ success: false, message: 'Username and password are required' });

        try {
            const hrmsResult = await authenticateHRMSUser(username, password, masterPool);
            if (hrmsResult?.rbacUser) {
                if (!hrmsResult.rbacUser.is_active) return res.status(403).json({ success: false, message: 'Account deactivated' });
                return issueAuthResponse(res, buildUserResponse(hrmsResult.rbacUser));
            }
        } catch (error) {
            if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
            console.error('HRMS authentication failed:', error);
        }

        const [rows] = await masterPool.query(
            `SELECT * FROM users
             WHERE (username = ? OR email = ?)
               AND is_active = 1 LIMIT 1`,
            [username, username]
        );
        const user = rows[0];
        if (!user || user.hrms_id || !user.password_hash || !(await bcrypt.compare(password, user.password_hash))) {
            return res.status(401).json({ success: false, message: 'Invalid username or password' });
        }
        return issueAuthResponse(res, buildUserResponse(user));
    } catch (error) {
        console.error('Login error:', error);
        res.status(500).json({ success: false, message: 'Login failed' });
    }
};

exports.hrmsSsoSession = async (req, res) => {
    try {
        const token = req.body.token || req.query.token;
        const payload = verifySsoToken(token);
        const resolved = await resolveUserFromSsoPayload(payload, masterPool);
        if (!resolved) {
            return res.status(403).json({
                success: false,
                message: 'Your account is not registered on this site. Please contact an administrator to grant access.'
            });
        }
        const user = resolved.type === 'rbac'
            ? buildUserResponse(resolved.user)
            : resolved.type === 'student'
                ? {
                    id: resolved.student.id,
                    name: resolved.student.name,
                    username: resolved.student.username,
                    phone: resolved.student.phone,
                    role: 'student',
                    admission_number: resolved.student.admission_number,
                    student_photo: resolved.student.student_photo,
                    course: resolved.student.course,
                    branch: resolved.student.branch,
                    college: resolved.student.college,
                    current_year: resolved.student.current_year,
                    current_semester: resolved.student.current_semester
                }
                : null;
        if (!user) {
            return res.status(403).json({
                success: false,
                message: 'Your account is not registered on this site. Please contact an administrator to grant access.'
            });
        }
        return issueAuthResponse(res, user);
    } catch (error) {
        console.error('HRMS SSO error:', error);
        res.status(error.statusCode || 401).json({ success: false, message: error.message || 'Invalid HRMS SSO token' });
    }
};

exports.getSsoConfig = (_req, res) => {
    res.json({
        success: true,
        hrmsPortalUrl: process.env.HRMS_PORTAL_URL || 'https://hrms.pydah.edu.in'
    });
};

// Copy to firebase-config.js (git-ignored) and fill in your Firebase web app.
// Firebase console → Project settings (project "pico-ceo") → Your apps → Web app → SDK setup.
export const firebaseConfig = {
  apiKey: '',
  authDomain: 'pico-ceo.firebaseapp.com',
  projectId: 'pico-ceo',
  appId: '',
};

// Firebase AI Logic enforces App Check. Create a reCAPTCHA Enterprise key for
// this site and register it under App Check → Apps → your web app.
// On localhost the app uses an App Check debug token instead (printed in the
// browser console; register it under App Check → Manage debug tokens).
export const recaptchaEnterpriseSiteKey = '';

'use strict';

const firebaseRulesPlugin = require('@firebase/eslint-plugin-security-rules');

const recommended =
  firebaseRulesPlugin.flatRecommended ||
  (firebaseRulesPlugin.default &&
    firebaseRulesPlugin.default.configs &&
    firebaseRulesPlugin.default.configs['flat/recommended']) ||
  [];

module.exports = [
  {
    ignores: ['dist/**/*', 'node_modules/**/*']
  }
].concat(Array.isArray(recommended) ? recommended : [recommended]);

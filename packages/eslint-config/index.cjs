/** @type {import('eslint').Linter.Config} */
module.exports = {
	root: true,
	env: {
		browser: true,
		es2022: true,
		node: true
	},
	ignorePatterns: [
		'node_modules',
		'dist',
		'build',
		'.vercel',
		'.netlify'
	],
	extends: [
		'eslint:recommended',
		'plugin:@typescript-eslint/recommended',
		'prettier'
	],
	parser: '@typescript-eslint/parser',
	parserOptions: {
		ecmaVersion: 'latest',
		sourceType: 'module',
		project: ['./tsconfig.json'],
		tsconfigRootDir: process.cwd()
	},
	plugins: ['@typescript-eslint'],
	overrides: [
		{
			files: ['*.js', '*.cjs', '*.mjs'],
			parserOptions: {
				sourceType: 'module',
				tsconfigRootDir: process.cwd()
			}
		}
	],
	rules: {
		'@typescript-eslint/consistent-type-imports': 'warn',
		'@typescript-eslint/no-explicit-any': 'off',
		'@typescript-eslint/no-namespace': 'off',
		'@typescript-eslint/no-unused-vars': [
			'warn',
			{
				vars: 'all',
				args: 'after-used',
				argsIgnorePattern: '^_',
				ignoreRestSiblings: true
			}
		]
	}
};

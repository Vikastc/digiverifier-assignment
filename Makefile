.PHONY: setup run test build

setup:
	npm install
	cd web && npm install

run:
	npm run dev

test:
	npm test

build:
	cd web && npm run build
	npm run build

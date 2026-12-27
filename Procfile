web: npm run start:${MIRRO_SERVICE:-web}
worker: npm run start -w @mirro/worker
release: if [ "${MIRRO_SERVICE:-web}" = web ]; then npm run db:migrate; fi

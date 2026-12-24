#!/bin/sh
# A certificate authority for one run of the journeys, in the folder $1: a root and an intermediate in
# the form Caddy keeps its own local ones, so that Caddy takes them over as its own (compose.journeys.yaml)
# and signs with them the names that end in .internal, as it does on every server. All servers of a run
# share it, so they and the browsers can trust each other as they would with public certificates.
set -eu
cd "$1"
key='-newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes'
# shellcheck disable=SC2086
openssl req -x509 $key -keyout root.key -out root.crt -days 30 -subj '/CN=Tilee journeys' \
  -addext basicConstraints=critical,CA:TRUE,pathlen:1 -addext keyUsage=critical,keyCertSign,cRLSign
# shellcheck disable=SC2086
openssl req $key -keyout intermediate.key -out intermediate.csr -subj '/CN=Tilee journeys, intermediate'
printf '%s\n' basicConstraints=critical,CA:TRUE,pathlen:0 keyUsage=critical,keyCertSign,cRLSign \
  subjectKeyIdentifier=hash authorityKeyIdentifier=keyid > extensions
openssl x509 -req -in intermediate.csr -CA root.crt -CAkey root.key -CAcreateserial -days 30 -extfile extensions -out intermediate.crt
openssl x509 -in intermediate.crt -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64 > intermediate.spki
rm -f intermediate.csr extensions root.srl
chmod 0644 ./*

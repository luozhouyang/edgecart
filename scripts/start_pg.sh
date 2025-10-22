#!/bin/bash

docker run --name edgecart \
  -e POSTGRES_USER=edgecart \
  -e POSTGRES_PASSWORD=edgecart \
  -e POSTGRES_DB=edgecart \
  -p 5432:5432 \
  -v $PWD/.data:/var/lib/postgresql/data \
  -d postgres:16

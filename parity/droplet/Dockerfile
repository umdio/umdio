# The droplet's API app: the repo at master plus the uncommitted edit that is
# deployed there (deployed.patch). Build context is the repo root.
FROM ruby:2.7

WORKDIR /umdio
COPY parity/droplet/Gemfile ./Gemfile
RUN bundle install

COPY server.rb config.ru openapi.yaml ./
COPY app ./app
COPY parity/droplet/deployed.patch /tmp/deployed.patch
RUN patch -p1 < /tmp/deployed.patch

ENV RACK_ENV=development
CMD ["bundle", "exec", "puma", "-p", "3000"]

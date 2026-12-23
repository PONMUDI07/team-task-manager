\# Canteen Queue



A simple token-based canteen queue application built with Node.js, Express and PostgreSQL, and containerized using Docker.



\## Features



\- Customers can take a queue token.

\- Customers can view the currently serving token.

\- Customers can check the number of people waiting ahead.

\- Counter staff can call the next token using a staff key.

\- PostgreSQL stores queue tokens persistently.

\- Docker Compose runs the application and database together.

\- Health and readiness endpoints are available.



\## Requirements



\- Docker Desktop

\- Docker Compose



\## Configuration



Create your environment file:



```bash

cp .env.example .env

```



On Windows PowerShell:



```powershell

Copy-Item .env.example .env

```



Edit `.env` and replace the sample values:



\- `POSTGRES\_USER`: Database username.

\- `POSTGRES\_PASSWORD`: Strong password using letters and numbers.

\- `POSTGRES\_DB`: Database name.

\- `STAFF\_KEY`: Staff access key (at least 12 characters).



Never commit `.env` or share its secret values.



\## Run the application



Start the application and PostgreSQL database with one command:



```bash

docker compose up --build

```



Open the application:



http://localhost:8080



To stop the application, press `Ctrl + C`.



To stop and remove the containers:



```bash

docker compose down

```



The named PostgreSQL volume preserves database data when containers are removed.



\## Optional: Adminer



Start the optional database browser:



```bash

docker compose --profile tools up --build

```



Open:



http://localhost:8081



\## Testing



Run the Docker configuration checks:



```bash

node tools/check-docker.mjs

```



Run the smoke test:



```bash

node tools/smoke-check.mjs http://localhost:8080 --expect-store postgres

```



\## Docker image



The application uses a multi-stage Docker build with:



\- Node.js 26 Alpine base image.

\- Production-only dependencies.

\- Non-root runtime user.

\- Docker health check.

\- `.dockerignore` to exclude unnecessary files and secrets.



\## Services



| Service | Description | Port |

|---|---|---|

| app | Canteen Queue application | 8080 |

| db | PostgreSQL 18 | 5432 |

| adminer | Optional database browser | 8081 |
## Application Screenshot

The Canteen Queue application running successfully
with Docker Compose and PostgreSQL.

![Canteen Queue Working](./canteen-queue-working.png)


\## Environment variables



All sensitive configuration is provided through `.env`. No passwords or staff keys are stored in the Docker image.


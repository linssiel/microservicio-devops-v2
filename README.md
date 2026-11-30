# NodeJs App — Pipeline CI/CD

[![CI/CD Pipeline](https://github.com/linssiel/microservicio-devops-v2/actions/workflows/ci.yml/badge.svg)](https://github.com/linssiel/microservicio-devops-v2/actions/workflows/ci.yml)

Microservicio Node.js (Express) con cálculo de descuentos y validación de órdenes, con un pipeline CI/CD completo en **GitHub Actions**: pruebas, análisis de seguridad, contenedor Docker, despliegue automático en entorno simulado y orquestación (Docker Compose y Kubernetes).

> Evaluación Parcial N°2 — 007D Ingeniería DevOps.
> Integrante: Ayline Rios Lepin

## 1. Endpoints

| Método | Ruta                  | Descripción                                          |
|--------|-----------------------|------------------------------------------------------|
| GET    | `/health`             | Estado del servicio y `version` (SHA del commit)     |
| POST   | `/api/discount`       | Calcula descuento (`amount`, `tier`, `isFirstPurchase`, `couponCode`) |
| POST   | `/api/validate-order` | Valida una orden (`customerEmail`, `items[]`)        |

## 2. Arquitectura del pipeline

```mermaid
flowchart LR
  A[push / PR] --> T[test<br/>Jest + cobertura<br/>Node 20 y 22]
  A --> D[dependency-scan<br/>npm audit + Snyk]
  T --> S[sonarcloud<br/>Quality Gate]
  T --> B
  D --> B
  S --> B[build-image<br/>Docker build + smoke test<br/>push a GHCR + atestación]
  B -->|solo main| C[deploy-compose<br/>staging]
  B -->|solo main| K[deploy-k8s<br/>kind]
  C & K -.->|si algo falla en main| AL[Issue de alerta]
```

Archivo: [`.github/workflows/ci.yml`](.github/workflows/ci.yml)

| Job | Qué hace | Indicador |
|-----|----------|-----------|
| `test` | `npm ci` + `jest --coverage` en Node 20 y 22; falla si un test falla o la cobertura baja de los umbrales | IE2 |
| `dependency-scan` | `npm audit --audit-level=high` y Snyk (`--severity-threshold=high`). **Bloqueante** (sin `continue-on-error`) | IE3 |
| `sonarcloud` | Análisis estático + cobertura. `sonar.qualitygate.wait=true`: si el Quality Gate falla, falla el job | IE3 |
| `build-image` | Construye la imagen con `docker buildx`, la prueba (smoke test) y, en `main`, la publica en GHCR con tag = SHA del commit | IE1 |
| `deploy-compose` | Descarga la imagen por SHA, `docker compose up --wait`, smoke tests | IE4 |
| `deploy-k8s` | Crea un clúster `kind`, aplica `k8s/`, espera el rollout y prueba `/health` | IE4 / IE5 |
| `alert-on-failure` | Si algo falla en `main`, abre un Issue con enlace a la ejecución | IE3 |

Las pull requests ejecutan test, escaneos y build; el **despliegue solo ocurre en `main`**.

## 3. Contenedores (IE1)

- [`Dockerfile`](Dockerfile) multi-stage sobre `node:22-alpine` (imagen liviana), solo dependencias de producción (`npm ci --omit=dev`).
- Se ejecuta con usuario no-root (`USER node`), tiene `HEALTHCHECK` y `.dockerignore`.
- `ARG GIT_SHA` → `APP_VERSION`: el commit queda dentro de la imagen y se expone en `/health`.

```bash
docker build --build-arg GIT_SHA=$(git rev-parse HEAD) -t node-app:local .
docker run --rm -p 3000:3000 node-app:local
curl localhost:3000/health
```

## 4. Orquestación (IE5)

**Docker Compose** ([`docker-compose.yml`](docker-compose.yml)): healthcheck, `restart: unless-stopped`, límites de CPU/memoria, `read_only`, `cap_drop: ALL`, `no-new-privileges`.

```bash
docker compose up --build        # local
```

**Kubernetes** ([`k8s/`](k8s/)):
- `Deployment`: 2 réplicas, `RollingUpdate` con `maxUnavailable: 0` (sin caída), readiness/liveness probes sobre `/health`, `requests/limits`, `securityContext` (no-root, FS de solo lectura, sin capabilities).
- `Service` ClusterIP (80 → 3000).
- `HorizontalPodAutoscaler`: 2–5 réplicas al 70 % de CPU.

```bash
kubectl apply -f k8s/namespace.yaml && kubectl apply -f k8s/
kubectl -n nodejs-app set image deployment/nodejs-app app=<imagen>
```

> En `kind` no hay metrics-server, por lo que el HPA queda creado pero sin métricas; en un clúster real escala según CPU.

## 5. Seguridad y gobernanza (IE3)

- **Dependabot** ([`.github/dependabot.yml`](.github/dependabot.yml)): PRs semanales para npm, imagen base Docker y GitHub Actions.
- **Snyk + npm audit**: bloquean ante vulnerabilidades HIGH/CRITICAL.
- **SonarCloud** con Quality Gate bloqueante.
- **Alerta**: Issue automático cuando el pipeline falla en `main`.
- **Actions fijadas por hash de commit** (supply chain): cada `uses:` apunta al SHA completo, con el tag como comentario (`# v4`), siguiendo la regla de SonarCloud "Use full commit SHA hash for this dependency". Dependabot (`github-actions`) propone las actualizaciones de esos hashes.
- **Permisos mínimos** (`permissions: contents: read` por defecto, elevados solo por job).
- Contenedor no-root y endurecido.

### Configuración requerida en GitHub

1. **Secrets** (Settings → Secrets and variables → Actions): `SNYK_TOKEN`, `SONAR_TOKEN`.
2. En `sonar-project.properties` reemplazar `sonar.projectKey` y `sonar.organization` por los del equipo.
3. **Branch protection** sobre `main` (Settings → Branches): exigir PR y los status checks `test`, `dependency-scan`, `sonarcloud` y `build-image`. Así un fallo de seguridad **bloquea el merge**.
4. **Environment** `staging` (Settings → Environments): opcional, permite aprobaciones manuales antes de desplegar.
5. Settings → Actions → General → Workflow permissions: _Read and write_ (para crear Issues y publicar en GHCR).

## 6. Trazabilidad (IE4)

Cada cambio se puede seguir de punta a punta:

1. **Commit/PR** → dispara el pipeline (cada ejecución queda registrada en la pestaña *Actions*).
2. **Imagen** etiquetada con el SHA completo del commit y con labels OCI (origen, revisión) vía `docker/metadata-action`.
3. **Atestación de procedencia** (`attest-build-provenance`): certifica qué commit y workflow construyó la imagen.
4. **Despliegue**: Compose y Kubernetes usan la imagen por SHA (nunca `latest`); en K8s se anota `change-cause` con commit y run id.
5. **Verificación**: `/health` devuelve `version` = SHA; el smoke test comprueba que coincide con el commit que disparó el pipeline.

## 7. Calidad (IE2)

- 32 pruebas unitarias y de API (Jest + Supertest), cobertura ≈ 98 %.
- Quality gate en [`jest.config.js`](jest.config.js): mínimo 80 % global (90 % ramas / 95 % líneas en `discountCalculator.js`). Si baja, el job `test` falla.
- Reportes: JUnit y cobertura (lcov/HTML) como artefactos; comentario de cobertura en cada PR; SonarCloud analiza el mismo `lcov.info`.

```bash
npm ci
npm test            # tests + cobertura + quality gate
```

## 8. Estructura

```
src/                       código del microservicio
tests/                     pruebas (discountCalculator, orderValidator, app)
Dockerfile, .dockerignore  contenedor
docker-compose.yml         orquestación Compose
k8s/                       orquestación Kubernetes
.github/workflows/ci.yml   pipeline CI/CD
.github/dependabot.yml     actualización/escaneo de dependencias
sonar-project.properties   configuración SonarCloud
```

## 9. Evidencias de ejecución

Repositorio: https://github.com/linssiel/microservicio-devops-v2

### 9.1 El pipeline bloquea cuando el análisis de seguridad falla (IE3)

**a) Dependencias vulnerables.** En la primera ejecución, el job *Escaneo de dependencias* falló porque `npm audit --omit=dev --audit-level=high` detectó vulnerabilidades en dependencias transitivas de Express:

| Paquete | Severidad | Advisory |
|---------|-----------|----------|
| `body-parser` 2.0.0 – 2.3.0 | High | GHSA-v422-hmwv-36x6, GHSA-27r3-jxmh-p828 (denegación de servicio) |
| `proxy-addr` 1.1.0 – 2.0.7 | Critical | GHSA-jqcg-44mw-7w3h (IP spoofing) |

![Pipeline bloqueado por npm audit](docs/evidencias/01-bloqueo-npm-audit.png)

Los jobs de construcción de imagen y de despliegue quedaron **omitidos**: no se publicó ni desplegó una imagen con vulnerabilidades. Se corrigió con `npm audit fix` (`body-parser` 2.4.0 y `proxy-addr` 2.0.8 en `package-lock.json`).

**b) Hallazgos de SonarCloud.** SonarCloud detectó en `.github/workflows/ci.yml` hallazgos de seguridad de severidad *High*: «Use full commit SHA hash for this dependency» (actions referenciadas por tag o rama en lugar de por el hash del commit, riesgo de cadena de suministro).

![Hallazgos de SonarCloud en ci.yml](docs/evidencias/06-sonar-hallazgos.png)

En el run #21 («correcciones en sonar») el job de **SonarCloud falló**, y esto detuvo el flujo: la construcción de la imagen y los dos despliegues quedaron omitidos, y se ejecutó el job *Alerta por fallo del pipeline*.

![Run #21 bloqueado en SonarCloud](docs/evidencias/05-run-bloqueado-sonar.png)

Corrección: todas las actions se fijaron al hash completo del commit (con el tag como comentario) y se añadió Dependabot para mantenerlas actualizadas.

### 9.2 Pipeline completo exitoso (IE2, IE3, IE4, IE5)

Run #22 sobre `main` (commit `15667b2`, duración 3 min 27 s, 5 artefactos). Todos los jobs en verde: pruebas en Node 20 y 22, escaneo de dependencias, SonarCloud, construcción y publicación de la imagen, y despliegue en Docker Compose y en Kubernetes (kind). El job de alerta queda omitido porque solo se ejecuta ante un fallo.

![Run #22 exitoso](docs/evidencias/02-run-exitoso.png)

### 9.3 Pruebas automatizadas y cobertura (IE2)

32 pruebas pasan (3 suites). Cobertura: 98,46 % de sentencias y líneas, 97,91 % de ramas, 100 % de funciones, por encima de los umbrales definidos en `jest.config.js`.

![Pruebas y cobertura](docs/evidencias/03-pruebas-cobertura.png)

### 9.4 Quality Gate de SonarCloud (IE3)

Quality Gate *Sonar way*: **Passed**. Cobertura 92,6 %, duplicaciones 0 %, 0 security hotspots, calificación A en fiabilidad y mantenibilidad. Seguridad muestra 5 *issues* abiertos (calificación C) que quedan como mejora pendiente.

![Quality Gate de SonarCloud](docs/evidencias/04-sonar-quality-gate.png)

## 10. Declaración de uso de IA

En el desarrollo de este proyecto se utilizaron herramientas de inteligencia artificial generativa como apoyo técnico y de redacción, manteniendo en todo momento la supervisión, validación y autoría sobre el resultado final:
Claude (Anthropic): Se utilizó como asistente técnico para comprender la estructura de los archivos de configuración del flujo de integración continua (GitHub Actions), manifiestos de Kubernetes (k8s/), optimización del Dockerfile y depuración de errores durante la automatización del pipeline (como la detección de vulnerabilidades en dependencias).
Gemini (Google): Se empleó como apoyo en la organización de ideas, síntesis de información técnica y revisión de estilo para la redacción de la documentación, conclusiones y reflexiones del informe.   
Referencias (Formato APA 7.ª ed.)   Anthropic. (2026). Claude [Modelo de lenguaje de gran tamaño]. https://claude.ai/Google. (2026). Gemini [Modelo de lenguaje de gran tamaño]. https://gemini.google.com/

## 11. Conclusión y reflexiones.

Al integrar este flujo de trabajo en mi microservicio, logré automatizar por completo el ciclo de vida del desarrollo, desde que subo un cambio a github hasta que el código queda validado, empaquetado y desplegado. La combinación de pruebas unitarias con control de cobertura, escaneos de seguridad (npm audit, Snyk y SonarCloud), contenerización segura y despliegues en entornos como Docker Compose y Kubernetes asegura que cada nueva versión sea estable, trazable y libre de vulnerabilidades conocidas antes de llegar a producción.

Al construir este pipeline sin un compañero me hizo cambiar la forma en que veo el desarrollo de software. Al principio puede parecer que configurar tantas herramientas como los manifiestos de Kubernetes, las reglas de calidad o el Dockerfile sin permisos de administrador quita tiempo de programación, pero en la práctica es todo lo contrario. Cuando el flujo se detuvo por la vulnerabilidad en body-parser, entendí lo importante de tener estos filtros automáticos: es mucho mejor que el pipeline falle frente a mí en segundos a que un problema de seguridad o un error pase desapercibido. También me permitió comprender cómo se conectan las piezas en un entorno real. No se trata solo de escribir códigos que funcionen, sino de garantizar que sea reproducible, escalable y fácil de mantener a futuro (incluso apoyándome en herramientas como Dependabot para no quedarme atrás con las actualizaciones). Aunque fue un desafío integrar y depurar cada etapa sola (además de volver a hacerlo ya que la primera vez por motivos personales hice todo mal y me saque la nota minima), ver cómo un simple git push dispara todas las validaciones y levanta el servicio automáticamente me da mucha más seguridad y confianza en mi trabajo, lo cual tambien hace que me de cuenta que esta asignatura no es para nada compleja, es solo darse el tiempo de leer bien y darse el tiempo de entender lo que se solicita para hacer las actividades sin complicaciones.

---

# Evaluación Parcial N°3 — Observabilidad y Entornos Reales en DevOps

> **Asignatura:** 007D Ingeniería DevOps (Duoc UC)  
> **Integrante:** Ayline Rios Lepin  
> **Extensión del repositorio:** [`microservicio-devops-v2`](https://github.com/linssiel/microservicio-devops-v2)

---

## 1. Monitoreo, Logging y Alertas (IE1)

### 1.1. Observabilidad Local (Prometheus, Grafana y Loki)

Mediante [`docker-compose.monitoring.yml`](docker-compose.monitoring.yml) se levanta el microservicio junto con **Prometheus**, **Grafana**, **Loki** y **Promtail**, validando carga real con [`scripts/generate-traffic.sh`](scripts/generate-traffic.sh):

![Stack de Observabilidad Local con Docker Compose](docs/evidencias/ep3/2-docker-compose-observabilidad.png.png)

Prometheus realiza *scraping* continuo sobre `http://node-app:3000/metrics` verificando ambos targets en estado `UP`:

![Targets Activos en Prometheus](docs/evidencias/ep3/5-prometheus-targets.png.png)

Los registros estructurados en JSON son recolectados por Promtail y almacenados en **Grafana Loki**, permitiendo inspeccionar método, ruta, código de estado HTTP y latencia (`duration_ms`):

![Logs Estructurados JSON en Grafana Loki](docs/evidencias/ep3/4-loki-logs-json.png.png)

Se configuraron 4 reglas de alerta en [`monitoring/prometheus/alerts.yml`](monitoring/prometheus/alerts.yml) (`AppCaida`, `TasaDeErrores5xxAlta`, `LatenciaP95Alta`, `MemoriaAlta`) y se comprobó su disparo (`FIRING`) al detener el contenedor de la aplicación:

| Estado Normal (`inactive`) | Alerta Disparada (`firing`) |
| :---: | :---: |
| ![Reglas de Alerta en Prometheus (Estado Normal)](docs/evidencias/ep3/6-prometheus-alertas-ok.png.png) | ![Disparo de Alerta AppCaida en Prometheus](docs/evidencias/ep3/7-prometheus-alerta-firing.png.png) |

### 1.2. Monitoreo y Alertas en Producción (AWS CloudWatch)

En AWS, las tareas ECS Fargate envían sus logs al grupo `/ecs/nodejs-app` con retención de 7 días y filtros de métricas personalizados:

![Grupo de Registros y Flujos Activos en CloudWatch Logs](docs/evidencias/ep3/15-cloudwatch-logs-grupo.jpg.png)

Cada entrada de log en producción mantiene el formato JSON estructurado y la trazabilidad exacta del commit desplegado (`version: e9b81cd...`):

![Logs Estructurados en JSON con Trazabilidad de Versión en CloudWatch](docs/evidencias/ep3/16-cloudwatch-logs-json-vivo.jpg.png)

Se aprovisionaron **4 alarmas en CloudWatch** (`nodejs-app-sin-instancias-saludables`, `nodejs-app-cpu-alta`, `nodejs-app-errores-5xx` y `nodejs-app-errores-en-logs`) verificadas en estado `CORRECTO`:

![Detalle y Umbrales de las 4 Alarmas en CloudWatch](docs/evidencias/ep3/17-cloudwatch-tabla-alarmas.png.png)

![Alarmas de CloudWatch en Estado OK](docs/evidencias/ep3/14-cloudwatch-alarmas-ok.jpg.png)

---

## 2. Despliegue Orquestado en AWS ECS Fargate y Teardown (IE2)

El despliegue en la nube se ejecuta de forma automatizada desde GitHub Actions empleando el rol IAM `LabRole`, registro privado en **Amazon ECR** y aprovisionamiento declarativo mediante **AWS CloudFormation**:

![Configuración de Rol IAM LabRole en AWS](docs/evidencias/ep3/8-aws-iam-labrole.jpg.png)

Tras superar pruebas unitarias, auditoría de dependencias, SonarCloud y despliegues simulados, el pipeline publica la imagen en ECR y despliega el servicio en **Amazon ECS Fargate**:

![Pipeline CI/CD Completo en Verde hacia AWS ECS Fargate](docs/evidencias/ep3/12-pipeline-cicd-produccion-verde.png.png)

El servicio `nodejs-app-service` opera con **2 de 2 tareas activas y saludables** detrás del Application Load Balancer:

![Servicio Orquestado en AWS ECS Fargate con 2/2 Tareas Saludables](docs/evidencias/ep3/18-aws-ecs-servicio-activo.jpg.png)

La petición HTTP directa al endpoint público `/health` del ALB confirma estado `UP` y coincidencia con el hash del commit desplegado:

![Verificación de Salud y Trazabilidad en Producción (/health)](docs/evidencias/ep3/13-endpoint-health-produccion.png.png)

### Apagado Controlado de Infraestructura (`aws-teardown.yml`)

Para gestionar responsablemente los recursos cloud una vez finalizadas las pruebas, se implementó un workflow manual con confirmación explícita (`DESTRUIR`) que elimina la pila de CloudFormation y verifica que no queden recursos activos:

| Ejecución de Teardown en Actions | Verificación Limpia en CloudFormation |
| :---: | :---: |
| ![Ejecución Exitosa del Apagado de Entorno (Teardown) en GitHub Actions](docs/evidencias/ep3/20-aws-teardown-workflow.png.png) | ![Confirmación de Eliminación de Infraestructura en AWS CloudFormation](docs/evidencias/ep3/21-cloudformation-entorno-limpio.png.png) |

---

## 3. Dashboards de Métricas Clave (IE3)

### 3.1. Dashboard Local en Grafana (`Microservicio Node.js - Visión general`)
Centraliza disponibilidad en tiempo real, versión activa, peticiones por ruta, errores HTTP 400/404, latencia por percentiles (`p50`, `p95`, `p99`), consumo de CPU y logs en vivo desde Loki:

![Dashboard de Observabilidad en Grafana](docs/evidencias/ep3/3-grafana-dashboard.jpg.png)

### 3.2. Dashboard en Producción en AWS CloudWatch (`nodejs-app-observability`)
Integra consumo de CPU y memoria del servicio ECS, tráfico y respuestas HTTP (`RequestCount`, `2XX`, `4XX`) del ALB, junto con el estado en tiempo real de las 4 alarmas:

![Dashboard Completo de Observabilidad en AWS CloudWatch](docs/evidencias/ep3/19-cloudwatch-dashboard-completo.png.png)

---

## 4. Políticas de Cumplimiento y Bloqueo del Pipeline (IE5 e IE6)

El ciclo de vida del código incorpora políticas automatizadas mediante **Dependabot**, auditoría de paquetes y **SonarQube Cloud** (*Quality Gate* obligatorio) que interrumpen el pipeline ante cualquier falla crítica antes de tocar producción:

![Historial de Workflows en GitHub Actions](docs/evidencias/ep3/1-actions-historial.png.png)

En el commit `dd98887`, SonarQube Cloud detectó problemas de confiabilidad y seguridad en `scripts/generate-traffic.sh` y `.github/workflows/ci.yml`, marcando el *Quality Gate* como `FAILED`:

![Issues de Calidad y Seguridad Detectados en SonarQube Cloud](docs/evidencias/ep3/11-sonarqube-issues-detectados.jpg.png)

![Detalle de Falla en Quality Gate de SonarCloud](docs/evidencias/ep3/10-sonarcloud-quality-gate-failed.jpg.png)

Como resultado, GitHub Actions **bloqueó automáticamente la ejecución**, cancelando los despliegues en Docker, Kubernetes y AWS ECS Fargate:

![Pipeline Bloqueado por Quality Gate de SonarCloud](docs/evidencias/ep3/9-pipeline-bloqueado-sonarcloud.png.png)

Al corregir las observaciones en el siguiente commit (`e9b81cd`), el *Quality Gate* aprobó y el flujo completó el despliegue a producción.

---

## 5. Integración en el Pipeline CI/CD y Toma de Decisiones Técnicas (IE4)

| Etapa / Herramienta | Señal / Métrica Obtenida | Decisión Técnica Habilitada |
| :--- | :--- | :--- |
| **Pruebas Unitarias + Cobertura** | Porcentaje de cobertura y éxito en Node.js 20.x y 22.x | Validar compatibilidad entre versiones LTS antes de construir la imagen Docker. |
| **SonarQube Cloud (Quality Gate)** | Bugs, vulnerabilidades, deuda técnica y *security hotspots* | **Bloqueo preventivo (Go/No-Go):** impedir que código defectuoso o inseguro llegue a producción. |
| **Despliegue Simulado (`compose` / `kind`)** | Arranque saludable (`/health`) antes del despliegue cloud | Detectar errores de configuración de contenedores o manifiestos sin consumir créditos de AWS. |
| **Prometheus + Grafana + Loki** | Latencia `p50/p95/p99`, tasa de errores por ruta y logs JSON | Identificar cuellos de botella por endpoint y depurar errores `400/404` mediante correlación de logs. |
| **CloudWatch Metrics + Alarmas** | `HealthyHostCount`, `CPUUtilization`, `HTTPCode_Target_5XX_Count` | Detectar degradación del servicio en ECS Fargate, evaluar escalamiento y activar recuperación automática. |
| **Workflow Teardown** | Estado de pilas en CloudFormation | Optimizar costos eliminando infraestructura cloud al finalizar las pruebas. |

---

## 6. Declaración de Uso de Inteligencia Artificial (EP3)

En el desarrollo de esta tercera evaluación se utilizaron herramientas de inteligencia artificial generativa como apoyo técnico y de redacción, manteniendo en todo momento la supervisión, validación y autoría sobre el resultado final, conforme a las directrices de Duoc UC (`https://bibliotecas.duoc.cl/ia`):

* **Claude (Anthropic):** Se utilizó como asistente técnico para diseñar las plantillas de CloudFormation (`aws/`), instrumentar el endpoint `/metrics` y los logs JSON estructurados, configurar el stack de Prometheus, Grafana y Loki, y depurar incidencias durante la automatización del pipeline.
* **Gemini (Google):** Se empleó como apoyo en la resolución de errores en el despliegue cloud, organización de las evidencias visuales, síntesis de información técnica y revisión de estructura para la documentación final.

**Referencias (Formato APA 7.ª ed.):**
* Anthropic. (2026). *Claude* [Modelo de lenguaje de gran tamaño]. https://claude.ai/
* Google. (2026). *Gemini* [Modelo de lenguaje de gran tamaño]. https://gemini.google.com/

---

## 7. Conclusiones y Reflexión Individual (EP3)

Con esta extensión logré llevar el microservicio desde un pipeline de validación local hacia un entorno real en la nube con **AWS ECS Fargate**, incorporando observabilidad completa tanto en local (Prometheus, Grafana y Loki) como en producción (CloudWatch Logs, métricas, dashboards y alarmas). Además, comprobé en la práctica cómo las políticas de calidad y seguridad en SonarQube Cloud bloquean automáticamente el despliegue cuando existen hallazgos críticos y cómo gestionar responsablemente los recursos cloud mediante un flujo automatizado de apagado (*teardown*).

En esta tercera etapa me di cuenta de que desplegar una aplicación en la nube es solo la mitad del trabajo, lo verdaderamente importante es poder ver qué está pasando adentro en tiempo real. Configurar Prometheus, Loki y CloudWatch me permitió entender cómo las métricas de latencia, los códigos de error y los logs estructurados con el hash del commit sirven para tomar decisiones rápidas sin adivinar dónde está fallando el sistema. También me quedó claro lo importante que es tener reglas estrictas en SonarCloud que frenen el flujo antes de tocar AWS, y la responsabilidad de apagar la infraestructura al terminar las pruebas para no malgastar recursos y lo importante de hacer las actividades con tiempo.
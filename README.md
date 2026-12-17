# Multi-cloud failover platform

[![CI](https://github.com/YanisRamy/terraform-multicloud/actions/workflows/ci.yaml/badge.svg)](https://github.com/YanisRamy/terraform-multicloud/actions/workflows/ci.yaml)
![Terraform](https://img.shields.io/badge/Terraform-%3E%3D1.11-623CE4?logo=terraform&logoColor=white)
![AWS](https://img.shields.io/badge/AWS-FF9900)
![Azure](https://img.shields.io/badge/Azure-0078D4)
![OpenStack](https://img.shields.io/badge/OpenStack-ED1944?logo=openstack&logoColor=white)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

One application on AWS, Azure and OpenStack, behind a gateway that keeps it available when a whole cloud fails.

**48,000 requests in 8 minutes, through Cloudflare, while every AWS server was destroyed: none failed.**

![Public dashboard during the loss of AWS](docs/screenshots/04-online-aws-down.png)

```mermaid
flowchart TB
  U[Users] -->|HTTPS| G[Failover gateway<br/>Cloudflare Workers]
  G --> L1 & L2 & L3
  subgraph AWS
    L1[ALB] --> A1[EC2, 2 zones] --> D1[(RDS PostgreSQL)]
  end
  subgraph Azure
    L2[Load Balancer] --> A2[VM Scale Set] --> D2[(Azure Database<br/>for PostgreSQL)]
  end
  subgraph OpenStack
    L3[Octavia] --> A3[Nova] --> D3[(PostgreSQL<br/>on Cinder)]
  end
```

## Results on the real clouds

92 resources ran on AWS (Paris), Azure (Poland) and OVHcloud (Gravelines), in December 2026. Each test below was run once.
The raw data of every request is in [`chaos/results/`](chaos/results).

### 1. Losing AWS at 100 requests per second, online

The gateway ran on Cloudflare Workers. I sent 100 requests per second for 8 minutes from France, and terminated both AWS
servers after one minute.

![Response time of each request, online](docs/outage-online.svg)

| | |
| --- | ---: |
| Requests | 48,000 |
| **Failed requests** | **0** |
| Slowest answer | 0.84 s |
| Response time: median, p95, p99 | 44 ms, 125 ms, 232 ms |
| Requests moved to another cloud | 242 |
| AWS absent from the traffic | 80 s, then back without any action |

Not planned: **OpenStack also stopped answering for 10 seconds**, near the end, without any failed request. Over the whole
test, 94 requests were moved away from it.

### 2. The load test that made everything collapse

The first try at 100 requests per second failed: **91% of the requests failed**. Measured cloud by cloud, Azure became slow at
30 requests per second. The gateway then asked a second cloud for each slow request, which doubled the load on the others, which
became slow in turn: a **retry storm**.

Two fixes:

- **A retry budget in the gateway.** Extra calls may add at most 10% to the load, after a burst of 10.
- **An efficient application.** It opened a new database connection, and read the password from the vault, for each request.
  It now reuses its connections, and a full server answers 503 at once instead of piling up requests.

| Same test: 30 s at 100 requests per second | Before | After |
| --- | ---: | ---: |
| **Failed requests** | **2,732 of 3,000** | **0 of 3,000** |
| Response time, median | 940 ms | 37 ms |
| Response time, p95 | 2,973 ms | 115 ms |
| Requests moved to another cloud | 99 | 0 |

### 3. Updating three clouds without downtime

The fix was deployed while the service ran, one cloud at a time: OVHcloud replaced its servers, Azure reimaged them one by one,
and AWS used a rolling instance refresh. During the 21 minutes of the update, a client sent 5 requests per second.

| | |
| --- | ---: |
| Requests | 6,250 |
| **Failed requests** | **0** |
| Longest absence of a cloud | 162 s (OpenStack, both servers replaced at once) |

### 4. A real capacity incident

Azure **ran out of capacity in Sweden** for the database, three times in a row, and for a larger size too. The gateway served
the traffic with AWS and OpenStack meanwhile. Azure then moved to Poland by changing one variable.

A mistake on the way: I recreated the resource group in Poland while Azure was still deleting the one of the same name in
Sweden. The deletion removed the new resources as they appeared. Wait for a deletion to end before reusing a name.

![Azure out of capacity, the service still available](docs/screenshots/06-azure-no-capacity.png)

### 5. The first tests, at 10 requests per second

Before the gateway moved to Cloudflare, it ran on a workstation. These tests showed that "zero failure" was not enough: some
users waited more than 3 seconds, because the gateway gave each cloud 3 seconds to answer. **Request hedging** fixed it.

![Response time of each request, before and after hedging](docs/outage.svg)

| 4,800 requests, AWS destroyed | Before | After hedging |
| --- | ---: | ---: |
| **Failed requests** | **0** | **0** |
| Slowest answer | 3.3 s | 0.9 s |
| Answers over 1 second | 41 | 0 |
| Response time, p99 | 798 ms | 359 ms |

**Isolation was checked each time:** no server and no database had a public address, and port 80 of the load balancers was
the only one open among ports 22, 80, 5432 and 8080.

What these tests do not prove: each one ran once, from one place, at a moderate load. Network conditions change from one run
to the next. And the gateway may send a request to two clouds: the visit counter, a write behind a GET, can then count one
visit twice. That is acceptable for a counter, not for an order or a payment, which need idempotent requests.

<details>
<summary>More screenshots</summary>

![AWS is back](docs/screenshots/05-online-recovered.png)
![First test: AWS down](docs/screenshots/02-aws-down.png)
![First test: all clouds healthy](docs/screenshots/01-all-healthy.png)

</details>

## Design decisions

| Decision | Why |
| --- | --- |
| One Terraform state per cloud | A failure of one provider must not block changes on the others |
| The gateway runs outside the three clouds | It must survive the failure of any of them |
| A failed request is sent to another cloud at once | Users do not wait for a health check or a DNS change |
| A second cloud is asked after 0.5 s of silence, and the first answer wins | A dead cloud often does not refuse a connection: it stays silent |
| Extra calls may add at most 10% to the load | Without this budget, the retries made the whole system collapse under load |
| The application reuses its database connections, and refuses at once when full | Opening a connection per request made it collapse at 30 requests per second |
| Only reads are forwarded | A write sent twice could be applied twice |
| A failed cloud gets no traffic for 5 seconds, then one request tests it | No time lost on a dead cloud, and automatic recovery |
| The remaining clouds share the traffic equally | One of them must not take the whole load and fail too |
| On OpenStack, each server also has its own firewall | Some providers allow no security group on new accounts. Where they do, both protections add up |
| Servers and databases have no public address | The load balancer is the only way in. No SSH port is open |

### Passwords

| Cloud | Where the database password is | In the Terraform state? |
| --- | --- | --- |
| AWS | Secrets Manager, created and rotated by RDS, read with the IAM role of the server | No |
| Azure | Key Vault, written from an ephemeral value, read with a managed identity | No |
| OpenStack | User data of the servers, as there is no standard equivalent at every provider | **Yes**: protect the state |

## Try it on your computer

No cloud account is needed, only Node 22. This starts three simulated clouds and the real gateway:

```bash
node gateway/local.mjs
# Open http://localhost:8090/dashboard, then stop the simulated AWS:
curl localhost:9101/toggle
```

Measure what users see during the failure:

```bash
node chaos/measure.mjs http://localhost:8090 60 10
```

## Deploy

Each cloud is independent: deploy one, two or three. You need Terraform 1.11 or later and credentials for each cloud.

```bash
cd stacks/aws        # or stacks/azure, stacks/openstack
cp terraform.tfvars.example terraform.tfvars
terraform init
terraform apply
terraform output url
```

Then deploy the gateway to Cloudflare Workers. The free plan is enough:

```bash
cd gateway
npm ci
npx wrangler login
ORIGINS="$(node origins.mjs aws azure openstack)"
npm run deploy -- --var "ORIGINS:$ORIGINS"
```

Cloudflare prints the public address: open it with `/dashboard`. To run the gateway on your computer instead, use
`ORIGINS="$ORIGINS" node local.mjs`.

## Deploy from GitHub, without stored passwords

[`bootstrap/`](bootstrap) creates, once, an identity that trusts this repository. For each run, GitHub signs a token and the
cloud exchanges it for credentials that expire by themselves. GitHub stores no cloud key.

```bash
cd bootstrap/aws     # or bootstrap/azure
terraform init
terraform apply -var github_repository=OWNER/REPOSITORY
terraform output github_variables     # to copy to the variables of the "production" environment in GitHub
```

Then run the **Deploy** workflow. Two protections matter here:

- **One repository and one environment**, matched exactly. A pull request from a fork gets nothing.
- **No path to administrator.** On AWS, each role that the workflow creates must carry a permissions boundary. On Azure, a
  condition limits the roles that it can grant to two Key Vault roles. Tests check both.

OVHcloud is not included: its OpenStack needs a stored password, so this stack is deployed from a workstation.

## Incident report by a language model

```bash
LLM_API_KEY=... node incident/report.mjs chaos/results
```

A language model can invent a figure, and a wrong incident report is worse than none. So the code computes the facts, and
the model only explains them. **A report is refused if it has a figure that is not in the facts, or if it omits a failure.**
The model then gets the reasons and tries again, and gives up after three attempts. This does not check the reasoning: a human
still has to. It works with any OpenAI-compatible API, and uses OVHcloud AI Endpoints by default.

## Cost

![Monthly cost by cloud](docs/cost.svg)

The services are not equivalent: see the [details and limits](docs/cost.md).

## Limits

- **Each cloud has its own database.** The visit counter differs from one to the next. Replicating data across clouds means
  choosing between consistency, latency and availability, and is out of scope here.
- **HTTP between the gateway and the clouds.** Only the AWS stack supports HTTPS, with `certificate_arn`. Real data would
  need TLS on every link.
- **Without security groups, the OpenStack firewall runs inside the servers.** An attacker who becomes administrator of a
  server could turn it off, which is not possible with a security group. Use them as soon as your quota allows it.
- **The databases are single servers.** The failure of one makes its cloud unavailable, and the gateway uses the others.
- **The gateway is a single service.** It depends on one provider, which is none of the three clouds. On Cloudflare, each
  instance of the gateway learns on its own that a cloud is down.
- **Cloudflare cannot call a bare IP address.** OVHcloud gives no name to its addresses, so the gateway reaches them through
  [sslip.io](https://sslip.io), a public DNS service. A real deployment would use its own domain name.
- **The clouds can still be reached without the gateway,** by anyone who knows their addresses.
- **The GitHub deployment and the incident report** are covered by tests, but have not been used on the real clouds yet.
- **A cloud can run out of capacity.** Choose the size of the Azure database with `database_size`, and its region with
  `location`: an Azure for Students subscription allows only a few regions.
- **The first deployment on a new AWS account can fail** on the Auto Scaling group, while AWS creates its service role. Run
  `terraform apply` again.

## Tests

```bash
(cd app && python -m unittest)
node --test */*.test.mjs
for dir in stacks/* bootstrap/*; do (cd $dir && terraform init -backend=false && terraform test); done
checkov --config-file .checkov.yaml
```

## Repository

```text
app/        the application and its cloud-init, shared by the three clouds
stacks/     one independent Terraform configuration per cloud
gateway/    failover gateway and live dashboard
chaos/      traffic generator that measures a failure, its results and charts
incident/   incident report by a language model, with checked figures
cost/       comparison of the three clouds, from official prices
bootstrap/  identity and state storage for GitHub Actions
```

## Author

**Yanis Ramy Oulad Daoud**, Cloud DevOps Engineer (work-study) and EPITA cybersecurity student:
[LinkedIn](https://www.linkedin.com/in/yanis-ramy-oulad-daoud-36940a1bb/) · [GitHub](https://github.com/YanisRamy)

Personal project, [MIT license](LICENSE).

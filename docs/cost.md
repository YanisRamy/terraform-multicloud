# Cost comparison

The same application, with the sizes used in this repository. Public prices without tax or free tier, read on 2026-12-17.
AWS prices are converted at 1.0704 USD per euro (European Central Bank).

![Monthly cost by cloud](cost.svg)

| Per month | AWS (Paris) | Azure (Sweden) | OpenStack (OVHcloud, Gravelines) |
| --- | ---: | ---: | ---: |
| Servers | €16.09 | €12.99 | €15.18 |
| Database | €12.28 | €13.21 | €7.59 |
| Load balancer | €18.05 | €16.64 | €6.06 |
| Outbound access | €34.10 | €29.93 | €2.04 |
| Public addresses | €10.23 | €6.72 | €1.97 |
| Disks | €3.87 | €8.37 | €0.43 |
| **Total per month** | **€94.62** | **€87.87** | **€33.28** |
| Total per hour | €0.130 | €0.120 | €0.046 |

## How to read it

- **The services are not equivalent.** AWS and Azure manage the database: backups, updates, recovery. On OpenStack it is a
  plain server, and that work is yours. The lower price does not include it.
- **The servers differ too:** 2 vCPU and 1 GB of memory on AWS and Azure, 1 vCPU and 2 GB on OpenStack.
- **Network equipment costs more than the servers** on AWS and Azure at this small scale.
- Not included: network traffic, load balancer capacity units, logs, secrets and backups beyond the free allowance.

Sources: [AWS Price List API](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/price-changes.html), [Azure Retail Prices API](https://learn.microsoft.com/rest/api/cost-management/retail-prices/azure-retail-prices), [OVHcloud catalog API](https://eu.api.ovh.com/v1/order/catalog/public/cloud?ovhSubsidiary=FR), [ECB](https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml).

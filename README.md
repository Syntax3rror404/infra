# infra

GitOps repository for my Kubernetes clusters. [Flux](https://fluxcd.io) applies
everything in here, nothing is deployed by hand. The active cluster is
**tokamak**: bare metal, Talos Linux, 3 control planes and 3 workers.

## Layout

```
flux/
├── clusters/
│   ├── base/               Flux Kustomizations shared by every cluster
│   └── tokamak/
│       ├── flux-instance.yaml    entry point: what Flux syncs
│       ├── cluster-values.yaml   domains, gateways, Keycloak, storage class, ...
│       ├── cluster-secrets.yaml  which secrets are read from OpenBao
│       ├── apps/                 enabled apps and their settings here
│       ├── gateway/              Envoy gateways, routes, WAF, CrowdSec
│       ├── policies/             Kyverno
│       ├── resources/            databases, CronJobs, dashboards
│       └── terraform/            runs terraform/talos inside the cluster
├── infrastructure/         cluster basics: Cilium, CoreDNS, cert-manager, ...
└── apps/                   library of apps, reusable by any cluster
terraform/talos/            Talos nodes and machine config
docs/                       operating guides (German)
```

`flux/apps` is a library. An app that tokamak does not use stays there on
purpose, another cluster may include it.

## How a change gets into the cluster

1. Commit to `main`. Flux checks the repository every minute.
2. `flux-system` applies `flux/clusters/tokamak`, which defines three more
   Kustomizations:

   | Kustomization | Path |
   |---|---|
   | `cluster-infrastructure` | `flux/infrastructure` |
   | `cluster-apps` | `flux/clusters/tokamak/apps` |
   | `cluster-resources` | `flux/clusters/tokamak/resources`, includes `gateway`, `policies` and `terraform` |

3. Flux replaces `${...}` with the values from `cluster-values` and
   `cluster-secrets`. `cluster-infrastructure` only gets `cluster-values`.

```bash
flux get kustomizations                                  # is everything applied?
flux get helmreleases -A                                 # did a release fail?
flux reconcile source git flux-system                    # do not wait for the interval
kubectl kustomize flux/clusters/tokamak/apps >/dev/null  # does it still build?
```

Chart versions are ranges, so new releases inside a range install themselves.
Renovate updates pinned versions and opens a pull request for the rest. A range
also hides new major versions: nobody reports them, check them now and then.

Talos changes are different: they are currently made with talos-commander, the
Terraform code is not in use.

## Enable or add an app

* **From the library:** add it to `flux/clusters/tokamak/apps/kustomization.yaml`.
  Settings for this cluster go into a patch file next to it.
* **New:** create `flux/apps/<name>/` with `kustomization.yaml`, `namespace.yaml`
  and `release.yaml`, then enable it the same way. Use `base/` and `overlays/`
  only if clusters need different variants.
* **Reachable by browser:** add a route under `gateway/external` (public) or
  `gateway/internal` (WireGuard only).

## Secrets

This repository is public. Never commit a secret, not even a temporary one.

Values live in OpenBao under `flux-tokamak/<app>`. The External Secrets Operator
copies them into the Secret `cluster-secrets`, prefixed with the app name: the
field `admin_password` of `flux-tokamak/keycloak` becomes
`${keycloak_admin_password}`. A new app needs its own entry in
`cluster-secrets.yaml`.

## Bootstrap a new cluster

1. Provision the nodes with `terraform/talos`. Start with the local backend and
   migrate the state into the cluster afterwards, see `backend.tf`.
2. Copy `flux/clusters/tokamak` to `flux/clusters/<name>`, adjust it and push.
3. Install Cilium and CoreDNS once by hand. Talos comes up without CNI and DNS
   here, and Flux cannot start without them. Use the namespace `kube-system`, the
   release names `cilium` and `coredns` and the values from
   `flux/infrastructure`, then Flux takes both over.
4. Create the credentials Flux needs to read this repository:

   ```bash
   kubectl create namespace flux-system
   kubectl create secret generic flux-system -n flux-system \
     --from-literal=username=git --from-literal=password=<github-token>
   ```

5. Install the Flux Operator and start the sync:

   ```bash
   helm install flux-operator oci://ghcr.io/controlplaneio-fluxcd/charts/flux-operator \
     --namespace flux-system
   kubectl apply -f flux/clusters/<name>/flux-instance.yaml
   ```

6. Initialise and unseal OpenBao, store the secrets and give External Secrets a
   token. Apps that need a secret only become ready after this step.

   ```bash
   kubectl create secret generic flux-openbao-token -n flux-system \
     --from-literal=token=<openbao-token>
   ```

## Data safety

There are no backups. Data is protected by Longhorn replicas on different nodes,
which covers a failed disk or node, but not deleted or corrupted data.

The storage class decides the number of replicas:

| Class | Replicas | Use for |
|---|---|---|
| `longhorn-prod` | 3 | everything that must not be lost |
| `longhorn-staging` | 2 | data that is annoying to lose |
| `longhorn` | 1 | data that can be recreated, this is `${default_storage_class}` |

Check before taking a node down:

```bash
kubectl get volumes.longhorn.io -n longhorn-system \
  -o custom-columns='PVC:.status.kubernetesStatus.pvcName,REPLICAS:.spec.numberOfReplicas,STATE:.status.robustness'
```

etcd needs two of the three control planes. Never take one down while another is
already missing.

## Guides

* [docs/crowdsec.md](docs/crowdsec.md): CrowdSec, and what to do when locked out
* [docs/coraza.md](docs/coraza.md): put another app behind the WAF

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
│       ├── apps/                 enabled apps, one folder each, see below
│       ├── gateway/              Envoy gateways, CrowdSec, routes without an app
│       ├── policies/             Kyverno
│       ├── resources/            database servers, CronJobs, private CA, RBAC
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
   | `cluster-resources` | `flux/clusters/tokamak/resources`, includes `gateway`, `policies`, `terraform` and `apps/<app>/resources` |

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

Everything about an app on this cluster is in one folder:

```
flux/clusters/tokamak/apps/<app>/
├── kustomization.yaml      which app of the library is used
├── settings.yaml           values that differ on this cluster
├── secret.yaml             only if needed: passwords for the chart
└── resources/              only if needed
    ├── kustomization.yaml
    ├── route-external.yaml     public
    ├── route-internal.yaml     WireGuard only
    └── database.yaml           user and database
```

The folder is listed in `apps/kustomization.yaml`, its `resources/` in
`resources/kustomization.yaml`. These are two places on purpose: routes and
databases need CRDs that the operators in `apps/` install. In one Kustomization, a
new cluster could never start, because Flux applies all of it or nothing.

* **From the library:** create the folder and list it. An app without settings for
  this cluster is listed directly, without a folder.
* **New:** create `flux/apps/<name>/` with `kustomization.yaml`, `namespace.yaml`
  and `release.yaml`, then enable it the same way.
* **Reachable by browser:** use the route of the chart if it has one, otherwise add
  `resources/route-external.yaml` or `route-internal.yaml`.
* **Which routes are public?** `ls flux/clusters/tokamak/apps/*/resources/route-external.yaml`
  plus `gateway/external`. Routes made by charts: `kubectl get httproute -A`.

## Secrets

This repository is public. Never commit a secret, not even a temporary one.

Values live in OpenBao under `flux-tokamak/<app>`. The External Secrets Operator
copies them into the Secret `cluster-secrets`, prefixed with the app name: the
field `admin_password` of `flux-tokamak/keycloak` becomes
`${keycloak_admin_password}`. A new app needs its own entry in
`cluster-secrets.yaml`.

Passwords for a chart belong in `apps/<app>/secret.yaml`, not in `settings.yaml`:
everybody who may read a HelmRelease can read its values. Flux merges both.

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

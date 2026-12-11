# Installing on AWS

How to run Auralith Project Hub on AWS for 10 to 100 people: one EC2 instance running the Docker Compose stack, PostgreSQL on RDS, and files in S3. Read `docs/Install-Docker.md` first; this guide changes only where the database and files live, and how the server is reached.

Each step gives the AWS console path and the matching AWS CLI command. The commands assume a shell with the AWS CLI v2 signed in to your account, and these variables:

```
REGION=us-east-1
NAME=auralith-projects
BUCKET=auralith-projects-files-<something unique>
```

## What you set up

| Part | Choice | Why |
|---|---|---|
| Server | EC2 `t4g.medium` (2 vCPU, 4 GB, Graviton), Amazon Linux 2023 arm64, 30 GB encrypted gp3 | Enough for 100 people. The image is published for arm64. |
| Database | RDS PostgreSQL 17, `db.t4g.small`, 20 GB encrypted gp3, automated backups for 7 days, not publicly accessible | Managed patches and snapshots. Multi-AZ is optional and doubles the cost. |
| Files | S3 bucket with public access blocked, default encryption and versioning | The app's S3 adapter. Versioning keeps overwritten or deleted objects for a while. |
| Access to S3 | An IAM role on the instance, limited to that bucket | No keys in `.env`. |
| Address | An Elastic IP and a DNS `A` record; Caddy gets the certificate | The bundled stack as it is. A load balancer with ACM is described at the end. |
| Network | Security groups: 80 and 443 in to the instance; 5432 in to RDS only from the instance | Nothing else is reachable. |
| Shell access | SSM Session Manager | No SSH port and no key pair. |
| Email | Amazon SES over SMTP (optional) | Invitations and notices by email. |

Check prices for your region in the AWS Pricing Calculator before you start.

## 1. Network and security groups

Use the region's default VPC. Console: **VPC > Security groups > Create security group**, twice:

- `auralith-app`: inbound TCP 80 and 443 from `0.0.0.0/0` and `::/0`, and UDP 443 the same (HTTP/3). No other inbound rules.
- `auralith-db`: inbound TCP 5432 from the security group `auralith-app` only.

```
VPC=$(aws ec2 describe-vpcs --region $REGION --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId' --output text)
APP_SG=$(aws ec2 create-security-group --region $REGION --vpc-id $VPC --group-name auralith-app --description "Auralith web" --query GroupId --output text)
for port in 80 443; do
  aws ec2 authorize-security-group-ingress --region $REGION --group-id $APP_SG \
    --ip-permissions "IpProtocol=tcp,FromPort=$port,ToPort=$port,IpRanges=[{CidrIp=0.0.0.0/0}],Ipv6Ranges=[{CidrIpv6=::/0}]"
done
aws ec2 authorize-security-group-ingress --region $REGION --group-id $APP_SG \
  --ip-permissions "IpProtocol=udp,FromPort=443,ToPort=443,IpRanges=[{CidrIp=0.0.0.0/0}],Ipv6Ranges=[{CidrIpv6=::/0}]"
DB_SG=$(aws ec2 create-security-group --region $REGION --vpc-id $VPC --group-name auralith-db --description "Auralith database" --query GroupId --output text)
aws ec2 authorize-security-group-ingress --region $REGION --group-id $DB_SG --protocol tcp --port 5432 --source-group $APP_SG
```

## 2. S3 bucket

Console: **S3 > Create bucket**. Keep "Block all public access" on, keep the default encryption (SSE-S3), turn on **Bucket Versioning**. Then **Management > Create lifecycle rule** to delete noncurrent versions after 30 days, so removed files don't stay forever.

```
aws s3api create-bucket --region $REGION --bucket $BUCKET \
  $( [ "$REGION" != us-east-1 ] && echo --create-bucket-configuration LocationConstraint=$REGION )
aws s3api put-public-access-block --bucket $BUCKET --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-versioning --bucket $BUCKET --versioning-configuration Status=Enabled
aws s3api put-bucket-lifecycle-configuration --bucket $BUCKET --lifecycle-configuration \
  '{"Rules":[{"ID":"old-versions","Status":"Enabled","Filter":{},"NoncurrentVersionExpiration":{"NoncurrentDays":30},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":2}}]}'
```

## 3. IAM role for the instance

Console: **IAM > Roles > Create role**, trusted entity **EC2**. Attach the managed policy `AmazonSSMManagedInstanceCore` (for Session Manager), and add this inline policy, named `auralith-files`, with your bucket name:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"],
      "Resource": "arn:aws:s3:::BUCKET/*"
    },
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket"],
      "Resource": "arn:aws:s3:::BUCKET"
    }
  ]
}
```

`ListBucket` lets a missing file answer "not found" instead of "access denied". The app needs nothing else.

```
cat > trust.json <<'JSON'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}
JSON
sed "s/BUCKET/$BUCKET/g" files-policy.json > policy.json   # the policy above, saved as files-policy.json
aws iam create-role --role-name $NAME --assume-role-policy-document file://trust.json
aws iam attach-role-policy --role-name $NAME --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
aws iam put-role-policy --role-name $NAME --policy-name auralith-files --policy-document file://policy.json
aws iam create-instance-profile --instance-profile-name $NAME
aws iam add-role-to-instance-profile --instance-profile-name $NAME --role-name $NAME
```

## 4. RDS PostgreSQL

Console: **RDS > Create database**, Standard create:

- Engine **PostgreSQL**, version **17** (the latest 17.x);
- Template **Production** or **Dev/Test**, instance class `db.t4g.small`, storage 20 GB gp3, **storage autoscaling** on;
- Master username `rds_admin`, and a password from `openssl rand -hex 32`, kept safe;
- Connectivity: the default VPC, **Public access: No**, security group `auralith-db` only;
- Database authentication: password;
- Additional configuration: initial database name empty, **automated backups** 7 days, **encryption** on, deletion protection on.

```
aws rds create-db-instance --region $REGION --db-instance-identifier $NAME \
  --engine postgres --engine-version 17 --db-instance-class db.t4g.small \
  --allocated-storage 20 --max-allocated-storage 100 --storage-type gp3 --storage-encrypted \
  --master-username rds_admin --master-user-password "$(openssl rand -hex 32 | tee rds-admin-password.txt)" \
  --vpc-security-group-ids $DB_SG --no-publicly-accessible \
  --backup-retention-period 7 --deletion-protection
aws rds wait db-instance-available --region $REGION --db-instance-identifier $NAME
aws rds describe-db-instances --region $REGION --db-instance-identifier $NAME --query 'DBInstances[0].Endpoint.Address' --output text
```

Keep the master password somewhere safe, then delete `rds-admin-password.txt`. RDS for PostgreSQL 17 requires TLS by default, so the app connects with `sslmode=require`.

## 5. EC2 instance

Console: **EC2 > Launch instance**:

- AMI **Amazon Linux 2023**, architecture **64-bit (Arm)**, type `t4g.medium`;
- **Key pair: Proceed without a key pair**;
- Network: the default VPC, security group `auralith-app`, auto-assign public IP off (the Elastic IP comes next);
- Storage: 30 GB gp3, **encrypted**;
- Advanced details: IAM instance profile `auralith-projects`, **Metadata version: V2 only**, and this **User data**:

```
#!/bin/bash
set -eu
dnf install -y docker git
systemctl enable --now docker
mkdir -p /usr/local/lib/docker/cli-plugins
curl -fsSL "https://github.com/docker/compose/releases/latest/download/docker-compose-linux-$(uname -m)" \
  -o /usr/local/lib/docker/cli-plugins/docker-compose
chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
```

Then **EC2 > Elastic IPs > Allocate**, and associate it with the instance. At your DNS provider, add an `A` record for your site name, such as `projects.example.com`, pointing at the Elastic IP.

```
AMI=$(aws ssm get-parameter --region $REGION --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 --query Parameter.Value --output text)
INSTANCE=$(aws ec2 run-instances --region $REGION --image-id $AMI --instance-type t4g.medium \
  --security-group-ids $APP_SG --iam-instance-profile Name=$NAME \
  --metadata-options HttpTokens=required,HttpEndpoint=enabled \
  --block-device-mappings 'DeviceName=/dev/xvda,Ebs={VolumeSize=30,VolumeType=gp3,Encrypted=true}' \
  --user-data file://user-data.sh --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$NAME}]" \
  --query 'Instances[0].InstanceId' --output text)
aws ec2 wait instance-running --region $REGION --instance-ids $INSTANCE
ALLOCATION=$(aws ec2 allocate-address --region $REGION --query AllocationId --output text)
aws ec2 associate-address --region $REGION --instance-id $INSTANCE --allocation-id $ALLOCATION
```

## 6. Open a shell

Console: **EC2 > Instances > select > Connect > Session Manager > Connect**. Or, with the Session Manager plugin installed: `aws ssm start-session --region $REGION --target $INSTANCE`.

Everything below runs in that shell, as root (`sudo -i`).

## 7. Make the database and its owner

The app's schema owner is not the RDS master user. Connect with a throwaway PostgreSQL 17 container, using the endpoint from step 4 and the master password:

```
docker run --rm -it postgres:17-alpine psql "postgresql://rds_admin@<endpoint>:5432/postgres?sslmode=require"
```

Then, with a new password from `openssl rand -hex 32` as the owner's:

```sql
create role auralith_projects_owner with login createrole password '<owner password>';
grant auralith_projects_owner to rds_admin;
create database auralith_projects with owner auralith_projects_owner;
revoke all on database auralith_projects from public;
\q
```

The owner needs `createrole` to make the app's runtime role during migrations. `grant ... to rds_admin` lets the master user create a database owned by it.

## 8. Settings and start

```
git clone --branch v1.0.0 https://github.com/kalpers/auralith-project-hub.git /srv/auralith
cd /srv/auralith/deploy
cp .env.example .env
chmod 600 .env
```

In `.env`, as in `docs/Install-Docker.md`, plus:

```
DATABASE_HOST=<endpoint from step 4>
DATABASE_OPTIONS=?sslmode=require
POSTGRES_SUPERUSER_PASSWORD=
OWNER_PASSWORD=<the owner password from step 7>
RUNTIME_PASSWORD=<a new openssl rand -hex 32>
FILE_STORAGE=s3
S3_BUCKET=<your bucket>
S3_REGION=<your region>
```

Leave `S3_ENDPOINT`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` empty: the app uses the instance role. Then start without the database profile:

```
docker compose up -d --wait
docker compose run --rm tools create-admin --email you@example.com --name "Your Name"
```

## 9. Email with SES (optional)

Console: **Amazon SES > Identities > Create identity**, verify your domain (SES gives the DNS records). New accounts are in the SES sandbox, which only sends to verified addresses: **Account dashboard > Request production access**. Then **SMTP settings > Create SMTP credentials**, and in `.env`:

```
SMTP_HOST=email-smtp.<region>.amazonaws.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=<SMTP user name>
SMTP_PASSWORD=<SMTP password>
SMTP_FROM=Auralith Projects <projects@example.com>
```

Run `docker compose up -d --wait` again to apply it.

## GitHub (optional)

Set it up as in "GitHub" in `docs/Install-Docker.md`, with the key in `/srv/auralith/deploy/github`. GitHub sends deliveries to the site from the internet, which the `auralith-app` security group already allows on 443. Don't limit 443 to your own addresses while the integration is on: deliveries would stop, and there is no regular polling to make up for them, only "Sync again" on the GitHub admin screen.

## 10. Backups

Take the app's backup every day, as `docs/Backups.md` describes in "With Docker Compose", and copy it off the instance, such as to a second bucket that only backups use:

```
docker compose run --rm tools backup --to /backups/$(date +%F)
aws s3 sync /srv/auralith/deploy/backups/$(date +%F) s3://<backup bucket>/$(date +%F)/
```

For that, add `s3:PutObject` on the backup bucket to the instance role. RDS automated snapshots and S3 versioning help with mistakes on one side, but only the app's backup keeps the database and files consistent with each other. To restore on AWS, make a new empty database as in step 7, point `.env` at it and a new or emptied bucket, then follow "With Docker Compose" in `docs/Backups.md` from step 3.

## Instead: a load balancer with ACM

If you'd rather end TLS at an Application Load Balancer with an ACM certificate (for example to add AWS WAF):

- create a target group on HTTP port 3200, health check path `/api/health`;
- in `compose.yml`, stop the `proxy` service and publish `web`'s port: `ports: ["3200:3200"]` under `web`;
- allow 3200 into `auralith-app` from the load balancer's security group only, and remove 80 and 443;
- set the ALB's idle timeout to at least 120 seconds, for live updates;
- keep `TRUSTED_PROXY_HOPS=1`: the load balancer is the one proxy.

## Taking it down

In this order: the instance, the Elastic IP (release it, or it is charged), the RDS instance (turn off deletion protection first; take a final snapshot if you want one), the bucket (empty it, including old versions), the IAM role and instance profile, then the two security groups.

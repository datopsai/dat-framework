# MinIO Training Guide for Fresh Graduates

**Last Updated:** February 5, 2026
**Audience:** Fresh college graduates joining the engineering team
**Prerequisites:** Basic understanding of file storage, HTTP/REST concepts

---

## Table of Contents

1. [What is MinIO?](#1-what-is-minio)
2. [Why MinIO? The Problem It Solves](#2-why-minio-the-problem-it-solves)
3. [Core Concepts](#3-core-concepts)
4. [Architecture](#4-architecture)
5. [Essential Operations](#5-essential-operations)
6. [MinIO Client (mc)](#6-minio-client-mc)
7. [Access Control & Security](#7-access-control--security)
8. [MinIO in DAT Platform](#8-minio-in-dat-platform)
9. [Best Practices](#9-best-practices)
10. [Monitoring & Debugging](#10-monitoring--debugging)
11. [Hands-On Exercises](#11-hands-on-exercises)

---

## 1. What is MinIO?

MinIO is a **high-performance, S3-compatible object storage** system. It's like having your own Amazon S3, but running on your own infrastructure.

### Simple Analogy

```
┌─────────────────────────────────────────────────────────────────┐
│                    MINIO = YOUR PRIVATE CLOUD DRIVE              │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Think of different storage types like this:                    │
│                                                                  │
│   📁 FILE SYSTEM (Local Disk)                                    │
│      - Like files on your laptop                                 │
│      - /home/user/documents/report.pdf                           │
│      - Limited to one machine                                    │
│                                                                  │
│   🗄️ DATABASE (PostgreSQL)                                       │
│      - Structured data in tables                                 │
│      - Great for queries, not for large files                    │
│      - SELECT * FROM users WHERE id = 1                          │
│                                                                  │
│   ☁️ OBJECT STORAGE (MinIO/S3)                                   │
│      - Like Google Drive or Dropbox                              │
│      - Store ANY file (images, videos, backups, logs)            │
│      - Access via HTTP/API                                       │
│      - Scales to petabytes                                       │
│      - bucket-name/folder/file.pdf                               │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### Key Characteristics

| Feature | Description |
|---------|-------------|
| **S3 Compatible** | Works with any S3 SDK/tool |
| **High Performance** | Designed for speed |
| **Scalable** | From laptop to petabytes |
| **Self-Hosted** | Run on your own infrastructure |
| **Open Source** | Free to use, Apache 2.0 license |

---

## 2. Why MinIO? The Problem It Solves

### The Storage Problem

```
┌─────────────────────────────────────────────────────────────────┐
│                    STORAGE CHALLENGES                            │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   ❌ LOCAL FILE SYSTEM PROBLEMS:                                 │
│   • Limited to single server                                     │
│   • Hard to scale                                                │
│   • No built-in redundancy                                       │
│   • Difficult to share across services                           │
│                                                                  │
│   ❌ DATABASE FOR FILES PROBLEMS:                                │
│   • BLOBs slow down queries                                      │
│   • Backups become huge                                          │
│   • Not designed for large files                                 │
│                                                                  │
│   ❌ CLOUD S3 PROBLEMS:                                          │
│   • Data leaves your infrastructure                              │
│   • Costs can grow unpredictably                                 │
│   • Compliance issues (data residency)                           │
│   • Vendor lock-in                                               │
│                                                                  │
│   ✅ MINIO SOLUTION:                                             │
│   • S3 API compatibility                                         │
│   • Self-hosted (data stays with you)                            │
│   • Horizontally scalable                                        │
│   • Built-in redundancy                                          │
│   • Free and open source                                         │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### Common Use Cases

| Use Case | Example |
|----------|---------|
| **Backups** | Database backups, system snapshots |
| **Logs** | Application logs, audit trails |
| **Media** | Images, videos, documents |
| **ML/AI** | Training data, model artifacts |
| **Static Assets** | Website assets, user uploads |
| **Data Lake** | Analytics data, raw data storage |

---

## 3. Core Concepts

### 3.1 Buckets

A **bucket** is like a top-level folder or container for your objects.

```
┌─────────────────────────────────────────────────────────────────┐
│                         BUCKETS                                  │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   MinIO Server                                                   │
│   ├── 📦 bucket: "user-uploads"                                  │
│   │   ├── profile-pics/                                          │
│   │   │   ├── user-1001.jpg                                      │
│   │   │   └── user-1002.jpg                                      │
│   │   └── documents/                                             │
│   │       └── report.pdf                                         │
│   │                                                              │
│   ├── 📦 bucket: "audit-logs"                                    │
│   │   ├── 2026/02/05/                                            │
│   │   │   ├── 00-00-00.log                                       │
│   │   │   └── 01-00-00.log                                       │
│   │   └── ...                                                    │
│   │                                                              │
│   └── 📦 bucket: "backups"                                       │
│       ├── postgres/                                              │
│       │   └── daily-2026-02-05.sql.gz                            │
│       └── redis/                                                 │
│           └── dump-2026-02-05.rdb                                │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

**Bucket Rules:**
- Names must be globally unique (within your MinIO instance)
- 3-63 characters, lowercase letters, numbers, hyphens
- Cannot be renamed after creation
- Can have policies (public/private access)

### 3.2 Objects

An **object** is any file stored in MinIO, consisting of:
- **Key** — The path/name (e.g., `photos/vacation/beach.jpg`)
- **Data** — The actual file content
- **Metadata** — Information about the object (size, type, custom headers)

```
┌─────────────────────────────────────────────────────────────────┐
│                         OBJECT ANATOMY                           │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Object: my-bucket/reports/2026/quarterly-report.pdf            │
│                                                                  │
│   ┌───────────────────────────────────────────────────────────┐ │
│   │ KEY (Path)                                                 │ │
│   │ reports/2026/quarterly-report.pdf                          │ │
│   ├───────────────────────────────────────────────────────────┤ │
│   │ DATA                                                       │ │
│   │ [Binary content of the PDF file]                           │ │
│   ├───────────────────────────────────────────────────────────┤ │
│   │ METADATA                                                   │ │
│   │ Content-Type: application/pdf                              │ │
│   │ Content-Length: 1048576                                    │ │
│   │ Last-Modified: 2026-02-05T10:30:00Z                        │ │
│   │ ETag: "d41d8cd98f00b204e9800998ecf8427e"                   │ │
│   │ x-amz-meta-author: "John Doe"          (custom)            │ │
│   │ x-amz-meta-department: "Finance"       (custom)            │ │
│   └───────────────────────────────────────────────────────────┘ │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 3.3 Object Keys (Paths)

Objects are stored in a **flat namespace** but keys can contain `/` to simulate folders:

```
# These are all valid object keys:
report.pdf
reports/2026/q1/report.pdf
user-uploads/1001/profile.jpg

# MinIO doesn't have real folders - the "/" is just part of the key name
# But tools and SDKs can display them as folders for convenience
```

---

## 4. Architecture

### 4.1 Single Server Mode

For development and small deployments:

```
┌─────────────────────────────────────────────────────────────────┐
│                    SINGLE SERVER MODE                            │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   ┌─────────────────────────────────────────────────────────┐   │
│   │                     MinIO Server                         │   │
│   │                                                          │   │
│   │    ┌─────────┐  ┌─────────┐  ┌─────────┐  ┌─────────┐   │   │
│   │    │ Disk 1  │  │ Disk 2  │  │ Disk 3  │  │ Disk 4  │   │   │
│   │    │  /data1 │  │  /data2 │  │  /data3 │  │  /data4 │   │   │
│   │    └─────────┘  └─────────┘  └─────────┘  └─────────┘   │   │
│   │                                                          │   │
│   └─────────────────────────────────────────────────────────┘   │
│                           │                                      │
│                           │ :9000 (API)                          │
│                           │ :9001 (Console)                      │
│                           ▼                                      │
│                      ┌─────────┐                                 │
│                      │ Clients │                                 │
│                      └─────────┘                                 │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 4.2 Distributed Mode (Production)

For high availability and large scale:

```
┌─────────────────────────────────────────────────────────────────┐
│                    DISTRIBUTED MODE                              │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐       │
│   │  Node 1  │  │  Node 2  │  │  Node 3  │  │  Node 4  │       │
│   │ ┌──────┐ │  │ ┌──────┐ │  │ ┌──────┐ │  │ ┌──────┐ │       │
│   │ │Disk 1│ │  │ │Disk 1│ │  │ │Disk 1│ │  │ │Disk 1│ │       │
│   │ │Disk 2│ │  │ │Disk 2│ │  │ │Disk 2│ │  │ │Disk 2│ │       │
│   │ └──────┘ │  │ └──────┘ │  │ └──────┘ │  │ └──────┘ │       │
│   └────┬─────┘  └────┬─────┘  └────┬─────┘  └────┬─────┘       │
│        │             │             │             │               │
│        └─────────────┼─────────────┼─────────────┘               │
│                      │             │                             │
│               ┌──────┴─────────────┴──────┐                     │
│               │      Load Balancer         │                     │
│               └─────────────┬──────────────┘                     │
│                             │                                    │
│                        ┌────┴────┐                               │
│                        │ Clients │                               │
│                        └─────────┘                               │
│                                                                  │
│   Features:                                                      │
│   • Data is distributed across nodes (erasure coding)            │
│   • Can survive node failures                                    │
│   • Horizontal scaling                                           │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 5. Essential Operations

### 5.1 Via Web Console

MinIO includes a web-based admin console (port 9001):

```
┌─────────────────────────────────────────────────────────────────┐
│                    MINIO WEB CONSOLE                             │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   URL: http://localhost:9001                                     │
│                                                                  │
│   Features:                                                      │
│   • Browse buckets and objects                                   │
│   • Upload/download files                                        │
│   • Create/delete buckets                                        │
│   • Manage users and policies                                    │
│   • View metrics and logs                                        │
│   • Configure bucket settings                                    │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 5.2 Via API (S3-Compatible)

MinIO speaks the S3 API, so any S3 SDK works:

```javascript
// Node.js with AWS SDK
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');

const client = new S3Client({
  endpoint: 'http://localhost:9000',
  region: 'us-east-1',  // Required but can be anything for MinIO
  credentials: {
    accessKeyId: 'minioadmin',
    secretAccessKey: 'minioadmin'
  },
  forcePathStyle: true  // Required for MinIO
});

// Upload a file
await client.send(new PutObjectCommand({
  Bucket: 'my-bucket',
  Key: 'documents/report.pdf',
  Body: fileContent,
  ContentType: 'application/pdf'
}));

// Download a file
const response = await client.send(new GetObjectCommand({
  Bucket: 'my-bucket',
  Key: 'documents/report.pdf'
}));
const data = await response.Body.transformToByteArray();
```

```python
# Python with boto3
import boto3

client = boto3.client(
    's3',
    endpoint_url='http://localhost:9000',
    aws_access_key_id='minioadmin',
    aws_secret_access_key='minioadmin'
)

# Upload
client.upload_file('local-file.pdf', 'my-bucket', 'documents/report.pdf')

# Download
client.download_file('my-bucket', 'documents/report.pdf', 'downloaded.pdf')

# List objects
response = client.list_objects_v2(Bucket='my-bucket', Prefix='documents/')
for obj in response.get('Contents', []):
    print(obj['Key'], obj['Size'])
```

---

## 6. MinIO Client (mc)

The `mc` command-line tool is the easiest way to interact with MinIO.

### 6.1 Setup

```bash
# Install mc (already in DAT containers)
# Or download from: https://min.io/download#/linux

# Configure alias for your MinIO server
mc alias set myminio http://localhost:9000 minioadmin minioadmin

# Configure for DAT MinIO
mc alias set dat http://dat-minio:9000 minioadmin minioadmin
```

### 6.2 Bucket Operations

```bash
# List buckets
mc ls myminio

# Create bucket
mc mb myminio/my-new-bucket

# Remove bucket (must be empty)
mc rb myminio/my-new-bucket

# Remove bucket and all contents (DANGEROUS!)
mc rb --force myminio/my-new-bucket
```

### 6.3 Object Operations

```bash
# Upload file
mc cp local-file.pdf myminio/my-bucket/
mc cp local-file.pdf myminio/my-bucket/folder/renamed.pdf

# Upload folder (recursive)
mc cp --recursive ./local-folder/ myminio/my-bucket/backup/

# Download file
mc cp myminio/my-bucket/file.pdf ./local-file.pdf

# Download folder
mc cp --recursive myminio/my-bucket/folder/ ./local-folder/

# List objects
mc ls myminio/my-bucket
mc ls myminio/my-bucket/folder/
mc ls --recursive myminio/my-bucket  # All objects

# Delete object
mc rm myminio/my-bucket/file.pdf

# Delete multiple objects
mc rm --recursive --force myminio/my-bucket/folder/

# Move/rename object
mc mv myminio/my-bucket/old-name.pdf myminio/my-bucket/new-name.pdf

# Copy between buckets
mc cp myminio/bucket1/file.pdf myminio/bucket2/
```

### 6.4 Useful Commands

```bash
# Get object info
mc stat myminio/my-bucket/file.pdf

# Cat file content (text files)
mc cat myminio/my-bucket/config.json

# Head (first N bytes)
mc head myminio/my-bucket/large-file.log

# Find objects
mc find myminio/my-bucket --name "*.pdf"
mc find myminio/my-bucket --larger 10MB
mc find myminio/my-bucket --older-than 30d

# Disk usage
mc du myminio/my-bucket

# Diff between local and remote
mc diff ./local-folder myminio/my-bucket/folder/

# Mirror (sync) local to remote
mc mirror ./local-folder myminio/my-bucket/folder/

# Watch for changes
mc watch myminio/my-bucket
```

### 6.5 Command Cheat Sheet

```
┌─────────────────────────────────────────────────────────────────┐
│                    MC COMMAND CHEAT SHEET                        │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  SETUP                                                           │
│  mc alias set name URL access secret    Configure connection     │
│  mc alias list                          List aliases             │
│                                                                  │
│  BUCKETS                                                         │
│  mc ls minio                            List buckets             │
│  mc mb minio/bucket                     Create bucket            │
│  mc rb minio/bucket                     Remove bucket            │
│                                                                  │
│  OBJECTS                                                         │
│  mc cp local minio/bucket/              Upload                   │
│  mc cp minio/bucket/file local          Download                 │
│  mc ls minio/bucket                     List objects             │
│  mc rm minio/bucket/file                Delete object            │
│  mc mv minio/bucket/old new             Move/rename              │
│                                                                  │
│  UTILITIES                                                       │
│  mc stat minio/bucket/file              Object info              │
│  mc cat minio/bucket/file               View content             │
│  mc find minio/bucket --name "*.pdf"    Search                   │
│  mc du minio/bucket                     Disk usage               │
│  mc mirror local minio/bucket/          Sync                     │
│                                                                  │
│  ADMIN                                                           │
│  mc admin info minio                    Server info              │
│  mc admin user list minio               List users               │
│  mc admin policy list minio             List policies            │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 7. Access Control & Security

### 7.1 Users and Access Keys

```bash
# Create a new user
mc admin user add myminio newuser newpassword

# List users
mc admin user list myminio

# Disable/enable user
mc admin user disable myminio newuser
mc admin user enable myminio newuser

# Delete user
mc admin user remove myminio newuser
```

### 7.2 Policies

Policies define what actions users can perform:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject"
      ],
      "Resource": [
        "arn:aws:s3:::my-bucket/*"
      ]
    }
  ]
}
```

```bash
# List built-in policies
mc admin policy list myminio
# Built-in: readonly, writeonly, readwrite, diagnostics, consoleAdmin

# Assign policy to user
mc admin policy attach myminio readwrite --user newuser

# Create custom policy
mc admin policy create myminio my-policy policy.json

# Assign custom policy
mc admin policy attach myminio my-policy --user newuser
```

### 7.3 Bucket Policies

Control access at the bucket level:

```bash
# Make bucket public (read-only)
mc anonymous set download myminio/public-bucket

# Make specific path public
mc anonymous set download myminio/my-bucket/public/

# Remove public access
mc anonymous set none myminio/my-bucket

# View current policy
mc anonymous get myminio/my-bucket
```

### 7.4 Pre-signed URLs

Generate temporary URLs for secure sharing:

```bash
# Generate download URL (expires in 7 days by default)
mc share download myminio/my-bucket/file.pdf

# Custom expiration
mc share download --expire 1h myminio/my-bucket/file.pdf    # 1 hour
mc share download --expire 24h myminio/my-bucket/file.pdf   # 24 hours

# Generate upload URL
mc share upload myminio/my-bucket/uploads/
```

---

## 8. MinIO in DAT Platform

### 8.1 How DAT Uses MinIO

```
┌─────────────────────────────────────────────────────────────────┐
│                    MINIO IN DAT PLATFORM                         │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   BUCKET                          PURPOSE                        │
│   ─────────────────────────────────────────────────              │
│                                                                  │
│   📦 dat-audit-logs                                              │
│      └── {year}/{month}/{day}/{hour}/                            │
│          └── audit-{timestamp}.json.gz                           │
│      Purpose: Immutable audit trail storage                      │
│      Retention: 7 years (compliance)                             │
│                                                                  │
│   📦 dat-agent-credentials                                       │
│      └── {agent-did}/                                            │
│          ├── public-key.pem                                      │
│          └── certificates/                                       │
│      Purpose: Agent credential storage                           │
│                                                                  │
│   📦 dat-backups                                                 │
│      ├── postgres/                                               │
│      │   └── daily-{date}.sql.gz                                 │
│      └── redis/                                                  │
│          └── dump-{date}.rdb                                     │
│      Purpose: Database backups                                   │
│                                                                  │
│   📦 dat-ml-models                                               │
│      └── anomaly-detection/                                      │
│          └── v{version}/                                         │
│              └── model.pkl                                       │
│      Purpose: ML model artifacts                                 │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 8.2 Accessing DAT MinIO

```bash
# Via Docker
docker exec -it dat-minio mc ls local

# Or configure mc on your machine
mc alias set dat http://localhost:9000 minioadmin minioadmin
mc ls dat

# Web Console
# Open: http://localhost:9001
# Login: minioadmin / minioadmin
```

### 8.3 Example: Storing Audit Logs

```javascript
// audit-storage-service example

const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
const zlib = require('zlib');

const minioClient = new S3Client({
  endpoint: process.env.MINIO_ENDPOINT || 'http://dat-minio:9000',
  region: 'us-east-1',
  credentials: {
    accessKeyId: process.env.MINIO_ACCESS_KEY,
    secretAccessKey: process.env.MINIO_SECRET_KEY
  },
  forcePathStyle: true
});

async function storeAuditLog(auditEvent) {
  const now = new Date();
  const key = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    String(now.getHours()).padStart(2, '0'),
    `audit-${now.toISOString()}.json.gz`
  ].join('/');

  // Compress the audit log
  const compressed = zlib.gzipSync(JSON.stringify(auditEvent));

  await minioClient.send(new PutObjectCommand({
    Bucket: 'dat-audit-logs',
    Key: key,
    Body: compressed,
    ContentType: 'application/gzip',
    ContentEncoding: 'gzip',
    Metadata: {
      'agent-did': auditEvent.agentDid,
      'action': auditEvent.action,
      'timestamp': now.toISOString()
    }
  }));

  return key;
}
```

---

## 9. Best Practices

### 9.1 Bucket Organization

```bash
# ✅ GOOD - Organized by purpose
dat-audit-logs/
dat-backups/
dat-uploads/
dat-temp/

# ❌ BAD - Everything in one bucket
data/
  audit/
  backups/
  uploads/
  temp/
```

### 9.2 Object Key Naming

```bash
# ✅ GOOD - Hierarchical, includes date
audit-logs/2026/02/05/14/event-abc123.json
backups/postgres/daily/2026-02-05.sql.gz
uploads/users/1001/profile/avatar.jpg

# ❌ BAD - Flat, no organization
event-abc123.json
backup-2026-02-05.sql.gz
avatar-1001.jpg
```

### 9.3 Use Lifecycle Policies

Automatically manage object retention:

```bash
# Configure lifecycle (delete after 90 days)
mc ilm rule add myminio/temp-bucket --expire-days 90

# List lifecycle rules
mc ilm rule list myminio/temp-bucket
```

### 9.4 Enable Versioning for Important Data

```bash
# Enable versioning
mc version enable myminio/important-bucket

# List versions
mc ls --versions myminio/important-bucket/file.pdf
```

### 9.5 Security Best Practices

| Practice | Description |
|----------|-------------|
| Use access keys | Don't share root credentials |
| Least privilege | Give minimum required permissions |
| Encrypt data | Enable server-side encryption |
| Use pre-signed URLs | For temporary access |
| Audit access | Enable access logging |

---

## 10. Monitoring & Debugging

### 10.1 Server Info

```bash
# Server status
mc admin info myminio

# Detailed server info
mc admin info myminio --json

# Service status
mc admin service status myminio
```

### 10.2 Metrics

MinIO exposes Prometheus metrics:

```bash
# View metrics endpoint
curl http://localhost:9000/minio/v2/metrics/cluster

# Key metrics:
# - minio_bucket_usage_total_bytes
# - minio_bucket_objects_count
# - minio_s3_requests_total
# - minio_s3_errors_total
```

### 10.3 Logs

```bash
# View MinIO logs
mc admin logs myminio

# Follow logs
mc admin logs myminio --follow

# Filter by type
mc admin logs myminio --type error
mc admin logs myminio --type warning
```

### 10.4 Health Check

```bash
# Cluster health
mc admin heal myminio

# Check specific bucket
mc admin heal myminio/my-bucket

# Health probe endpoints
curl http://localhost:9000/minio/health/live      # Liveness
curl http://localhost:9000/minio/health/ready     # Readiness
```

---

## 11. Hands-On Exercises

### Exercise 1: Basic Operations

```bash
# Connect to DAT MinIO
mc alias set dat http://localhost:9000 minioadmin minioadmin

# Create a test bucket
mc mb dat/test-bucket

# Upload a file
echo "Hello, MinIO!" > hello.txt
mc cp hello.txt dat/test-bucket/

# List contents
mc ls dat/test-bucket

# Download the file
mc cp dat/test-bucket/hello.txt downloaded.txt
cat downloaded.txt

# Delete the file
mc rm dat/test-bucket/hello.txt

# Delete the bucket
mc rb dat/test-bucket
```

### Exercise 2: Organizing Files

```bash
# Create bucket with folder structure
mc mb dat/my-project

# Upload files to different "folders"
mc cp report.pdf dat/my-project/documents/2026/
mc cp config.json dat/my-project/config/
mc cp image.png dat/my-project/assets/images/

# List recursively
mc ls --recursive dat/my-project

# Find specific files
mc find dat/my-project --name "*.pdf"
mc find dat/my-project --name "*.json"
```

### Exercise 3: Pre-signed URLs

```bash
# Create a file
echo "Secret content" > secret.txt
mc cp secret.txt dat/test-bucket/

# Generate a download URL (expires in 1 hour)
mc share download --expire 1h dat/test-bucket/secret.txt

# Copy the URL and test in browser
# The URL will expire after 1 hour
```

### Exercise 4: Bucket Policies

```bash
# Create a public bucket
mc mb dat/public-assets

# Upload a file
mc cp logo.png dat/public-assets/

# Make bucket public
mc anonymous set download dat/public-assets

# Access directly via HTTP
curl http://localhost:9000/public-assets/logo.png

# Remove public access
mc anonymous set none dat/public-assets
```

### Exercise 5: Mirror/Sync

```bash
# Create local directory with files
mkdir -p local-data/subfolder
echo "File 1" > local-data/file1.txt
echo "File 2" > local-data/subfolder/file2.txt

# Mirror to MinIO
mc mirror local-data dat/backup-bucket/local-data/

# Verify
mc ls --recursive dat/backup-bucket/local-data/

# Make a change locally
echo "File 3" > local-data/file3.txt

# Sync changes (only uploads new/changed files)
mc mirror local-data dat/backup-bucket/local-data/

# Verify
mc ls --recursive dat/backup-bucket/local-data/
```

---

## Quick Reference Card

```
┌─────────────────────────────────────────────────────────────────┐
│                   MINIO QUICK REFERENCE                          │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  WEB CONSOLE                                                     │
│  http://localhost:9001                  MinIO Console            │
│  Default: minioadmin / minioadmin                                │
│                                                                  │
│  API ENDPOINT                                                    │
│  http://localhost:9000                  S3-compatible API        │
│                                                                  │
│  MC SETUP                                                        │
│  mc alias set name URL access secret    Add server               │
│                                                                  │
│  BUCKETS                                                         │
│  mc mb minio/bucket                     Create                   │
│  mc rb minio/bucket                     Remove                   │
│  mc ls minio                            List all                 │
│                                                                  │
│  OBJECTS                                                         │
│  mc cp file minio/bucket/               Upload                   │
│  mc cp minio/bucket/file local          Download                 │
│  mc ls minio/bucket                     List                     │
│  mc rm minio/bucket/file                Delete                   │
│  mc mirror local minio/bucket/          Sync                     │
│                                                                  │
│  SHARING                                                         │
│  mc share download minio/bucket/file    Pre-signed URL           │
│  mc anonymous set download minio/bucket Public access            │
│                                                                  │
│  ADMIN                                                           │
│  mc admin info minio                    Server info              │
│  mc admin user add minio user pass      Create user              │
│  mc admin logs minio                    View logs                │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

*Document maintained by DatOps Engineering Team*

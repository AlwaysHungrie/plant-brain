# Setup

## This code is meant to be run on Raspberry pi 4 (4GB RAM)

> [!IMPORTANT]
> the Pi will not support `@qvac/sdk` SDK if you aren't running **Raspberry Pi OS 64-bit**.

Alternatively you can also simluate Raspberry pi on your machine by using docker.

## Start docker container

> [!IMPORTANT]
> `@qvac/sdk` requires a 64-bit ARM architecture (`arm64`). Ensure you use a 64-bit base image.

```
docker run -d \
  --platform linux/arm64 \
  --name rpi-os \
  -p 2222:22 \
  --memory="4g" \
  --memory-swap="4g" \
  --cpus="4" \
  debian:bookworm \
  sleep infinity
```

Connect docker container

```
docker exec -it rpi-os /bin/bash
```

## Setup SSH

This will ask you to setup a password.

```
# Install and configure SSH
apt-get update && apt-get install -y openssh-server
mkdir -p /run/sshd

# Set a root password
passwd root
# (enter a password when prompted)

# Allow root login via SSH
sed -i 's/#PermitRootLogin prohibit-password/PermitRootLogin yes/' /etc/ssh/sshd_config

# Start SSH
/usr/sbin/sshd
```

# Connect SSH

```
ssh root@localhost -p 2222
# Password you just set
```

# Setup CURL

```
# Check if curl exists
curl --version

# If not, install it
apt-get update && apt-get install -y curl libatomic1 libvulkan1

# Test it
curl https://httpbin.org/get
```

# Setup Node

```
# Install Node.js
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash
source ~/.bashrc
nvm install 18
nvm use 18

# Verify installation
node --version
npm --version
```

# Copy files

scp -P 2222 -r plant-brain root@localhost:/root/plant-brain

# Run the brain

cd /root/plant-brain
npm i @qvac/sdk
node index.js

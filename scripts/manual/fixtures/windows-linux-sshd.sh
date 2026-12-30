#!/bin/bash
# Only for the new disposable Ubuntu Base instance imported by the CI workflow.
set -euo pipefail
[[ $(uname -r) == *WSL2* && $(id -u) == 0 && ! -d /home/dshcheck ]]
export DEBIAN_FRONTEND=noninteractive
# Prevent package configuration from starting a second, network-facing daemon.
printf '#!/bin/sh\nexit 101\n' > /usr/sbin/policy-rc.d
chmod 755 /usr/sbin/policy-rc.d
apt-get -qq -o Acquire::Retries=3 update
apt-get -qq -o Acquire::Retries=3 install -y --no-install-recommends openssh-server python3 gcc libc6-dev make cmake git
useradd -m -s /bin/bash dshcheck
# A locked shadow entry blocks even key authentication under UsePAM=no.
usermod -p '*' dshcheck
install -d -m 0755 /run/sshd
install -d -m 0700 -o dshcheck /home/dshcheck/.ssh
printf 'restrict %s\n' "$2" > /home/dshcheck/.ssh/authorized_keys
chmod 0600 /home/dshcheck/.ssh/authorized_keys
chown dshcheck /home/dshcheck/.ssh/authorized_keys
cat > /run/dshcheck.conf <<EOF
Port $1
AddressFamily inet
ListenAddress 127.0.0.1
HostKey /etc/ssh/ssh_host_ed25519_key
AllowUsers dshcheck
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PermitUserRC no
DisableForwarding yes
UsePAM no
SetEnv LANG=C.UTF-8
Subsystem sftp internal-sftp
EOF
/usr/sbin/sshd -t -f /run/dshcheck.conf

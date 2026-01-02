var b = 0;

for (let c of tainted) {
    c;
    b++;
}

b;
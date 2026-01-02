var b = 0;
let c = 2;

for (let c of tainted) {
    c;
    b++;
}

b;
2;
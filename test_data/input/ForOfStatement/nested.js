var outer = [1, 2];
var inner = [3, 4];
var sum = 0;

for (let i of outer) {
    i;
    for (let j of inner) {
        j;
        sum = sum + i + j;
    }
}

sum;

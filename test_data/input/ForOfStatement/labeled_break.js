var a = [1, 2, 3];
var b = [4, 5, 6];
var sum = 0;

outer: 
for (let i of a) {
    i;
    for (let j of b) {
        j;
        if (i + j == 7) {
            break outer;
        }
        sum = sum + i + j;
    }
}

sum;
